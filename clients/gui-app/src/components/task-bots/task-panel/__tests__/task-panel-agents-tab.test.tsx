/**
 * The task panel's Workers tab, in the real panel over a real open-epic
 * session: the tab sits right after Bots, lists each bot's agents under the
 * bot's heading with their count, says each agent's state as a bot's row says
 * it, marks a read-only or set-aside agent as the Bots tab does, offers no way
 * to make an agent, and opens an agent's chat on a press.
 */
import {
  StrictMode,
  Suspense,
  use,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { chatTreeLayout } from "@/__tests__/chat-tree-virtual-layout";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  recordNegotiatedHostManifest,
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  BRANCH_COMPUTER_METHODS,
  manifestOf,
} from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type {
  HostNotificationsIndicatorState,
  HostNotificationsIndicatorStateResponse,
} from "@traycer/protocol/host/notifications/contracts";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { disposeAllChatSessions } from "@/lib/registries/chat-session-registry";
import {
  holdChatSession,
  pendingApproval,
} from "@/stores/chats/test-support/held-chat-session";
import { __setHostAgentActivityStateForTests } from "@/stores/agent-activity-store";
import {
  requestSidebarNodeReveal,
  useSidebarNodeRevealStore,
} from "@/stores/epics/sidebar-node-reveal-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import {
  DEFAULT_AGENTS_VIEW,
  TASK_PANEL_TABS,
  useTaskPanelStore,
} from "@/stores/task-bots/task-panel-store";
import { TaskPanel } from "../task-panel";
import { SET_CHAT_ARCHIVED_METHOD } from "@/hooks/epic/use-chat-archive-support";
import { BotSettingsDialogMount } from "@/components/task-bots/bot-settings-dialog";
import {
  closeBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import {
  PaneFocusProbeContext,
  PaneSurfaceActivityContext,
} from "@/components/epic-tabs/pane-visibility-context";
import { TaskPanelAgentsTab } from "../task-panel-agents-tab";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  TeammateTaskBotsContext,
  useTeammateTaskBots,
} from "../use-teammate-task-bots";
import { TaskChatIndicatorScope } from "../task-chat-indicator-scope";
import {
  TaskPanelCanvasScreenProvider,
  useOpenTaskBots,
  useOpenTaskChatRows,
} from "../use-task-bots";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { TaskPanelDrawerContext } from "../task-panel-drawer-context";
import type { VirtualRowPinStore } from "@/components/epic-canvas/sidebar/virtual-row-pins";

type CapturedVirtualRowPins = VirtualRowPinStore;

const capturedVirtualRowPinStores = vi.hoisted(() => ({
  stores: [] as CapturedVirtualRowPins[],
}));

const SUSPENSE_PENDING = new Promise<never>(() => {});

function SuspendWhile(props: { readonly active: boolean }): null {
  if (props.active) use(SUSPENSE_PENDING);
  return null;
}

const archiveMutations = vi.hoisted(() => ({
  pending: false,
  resolvePending: null as (() => void) | null,
}));
const originalGetClientRects = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  "getClientRects",
);

function exposeFocusableLayout(): void {
  Object.defineProperty(HTMLElement.prototype, "getClientRects", {
    configurable: true,
    value: () => [new DOMRect(0, 0, 1, 1)],
  });
}

function restoreFocusableLayout(): void {
  if (originalGetClientRects === undefined) {
    Reflect.deleteProperty(HTMLElement.prototype, "getClientRects");
  } else {
    Object.defineProperty(
      HTMLElement.prototype,
      "getClientRects",
      originalGetClientRects,
    );
  }
}

vi.mock("@/hooks/epic/use-epic-chat-mutations", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-epic-chat-mutations")
  >()),
  useEpicArchiveChats: () => ({
    mutateAsync: () => {
      if (archiveMutations.pending) {
        return new Promise((resolve) => {
          archiveMutations.resolvePending = () => {
            resolve([
              {
                status: "fulfilled",
                value: { updated: true, outcome: "applied" },
              },
            ]);
          };
        });
      }
      return Promise.resolve([
        { status: "fulfilled", value: { updated: true, outcome: "applied" } },
      ]);
    },
  }),
}));

vi.mock(
  "@/components/epic-canvas/sidebar/virtual-row-pins",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/epic-canvas/sidebar/virtual-row-pins")
      >();
    return {
      ...actual,
      createVirtualRowPinStore: () => {
        const store = actual.createVirtualRowPinStore();
        capturedVirtualRowPinStores.stores.push(store);
        return store;
      },
    };
  },
);

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (await import("@/__tests__/chat-tree-virtual-layout")).mockReactVirtual(
    importOriginal,
  ),
);

/** Each host's answer to the indicator query, by host id. */
const answers = vi.hoisted(() => ({
  byHost: new Map<string, HostNotificationsIndicatorStateResponse>(),
}));

/** What the cloud lists for the task, and the tiles its rows open as. */
const cloud = vi.hoisted(() => ({
  result: {
    data: { chats: [] as CloudChatSummaryV13[] },
    dataUpdatedAt: 0,
  },
  cloudRefFor: [] as Array<{ chatId: string; name: string }>,
}));

const viewport = vi.hoisted(() => ({ mobile: false }));

vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>();
  return { ...actual, isMobileViewport: () => viewport.mobile };
});

vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatList: () => cloud.result,
}));

vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => "Dana",
}));

vi.mock(
  "@/lib/commands/sources/open/chats-subpage",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/lib/commands/sources/open/chats-subpage")
    >()),
    poolChatOpenerRef: () => null,
  }),
);

vi.mock("@/lib/chats/chat-open-tile-ref", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/chats/chat-open-tile-ref")>()),
  makeCloudChatOpenTileRef: (input: {
    readonly chat: CloudChatSummaryV13;
    readonly name: string;
  }) => {
    cloud.cloudRefFor.push({
      chatId: input.chat.identity.chatId,
      name: input.name,
    });
    return {
      id: input.chat.identity.chatId,
      instanceId: `inst-${input.chat.identity.chatId}`,
      type: "chat",
      name: input.name,
      hostId: input.chat.ownerHostId,
    };
  },
}));

vi.mock("@/hooks/notifications/use-fleet-notification-indicators", () => ({
  useFleetNotificationIndicators: (input: {
    readonly scopes: ReadonlyArray<{
      readonly hostId: string;
      readonly chatIds: ReadonlyArray<string>;
    }>;
  }) =>
    input.scopes.map((scope) => {
      const chats = answers.byHost.get(scope.hostId)?.chats ?? {};
      return {
        hostId: scope.hostId,
        chatIds: scope.chatIds,
        dead: false,
        reachable: true,
        data: {
          epics: {},
          chats: Object.fromEntries(
            scope.chatIds.flatMap((chatId) =>
              Object.hasOwn(chats, chatId) ? [[chatId, chats[chatId]]] : [],
            ),
          ),
          complete: true,
        },
        hasAnswer: true,
        isPending: false,
        error: null,
      };
    }),
}));

vi.mock(
  "@/hooks/notifications/use-host-notification-indicators-query",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/notifications/use-host-notification-indicators-query")
    >()),
    useHostNotificationIndicators: (args: {
      readonly hostId: string | null;
    }) => ({
      data: answers.byHost.get(args.hostId ?? "") ?? {
        epics: {},
        chats: {},
        complete: true,
      },
      hasAnswer: true,
      isPending: false,
      isFetching: false,
      error: null,
      refetch: () => Promise.resolve(),
      hostId: args.hostId,
    }),
  }),
);

// A More view's body is a sidebar panel (the file tree, comments, sharing),
// which this suite does not stand up; the name at the row's end is the claim.
vi.mock("../task-panel-sections", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../task-panel-sections")>()),
  TaskPanelSection: () => null,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
  useHostDirectoryEntryForHostId: () => null,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => ({
    getActiveHostId: () => "host-a",
    onChange: () => () => undefined,
  }),
}));

vi.mock(
  "@/components/epic-canvas/panels/epic-connection-pill",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/epic-canvas/panels/epic-connection-pill")
    >()),
    EpicConnectionStatusReader: () => null,
  }),
);

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => Promise.resolve(),
  useRouterState: (options: {
    readonly select: (state: {
      readonly location: { readonly pathname: string };
    }) => unknown;
  }) => options.select({ location: { pathname: "/epics" } }),
}));

const EPIC_ID = "epic-agents-tab";
const HOST = "host-a";
const OWNER = "owner-1";

const FAILED_TURN: HostNotificationsIndicatorState = {
  pendingFork: false,
  pendingApproval: false,
  pendingInterview: false,
  unreadFailure: true,
  unreadDone: false,
  unreadCount: 1,
};

const DONE: ChatMigrationResult = {
  runId: 1,
  quiet: false,
  outcome: "done",
  reason: null,
  kindlessAreUpdating: false,
  exemptChatIds: [],
  uncheckedChatIds: [],
  setAsideChatIds: [],
  counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
};

type Chats = Parameters<typeof warmEpic>[1];

function chatOf(id: string, overrides: Parameters<typeof chatProjection>[1]) {
  return chatProjection(id, {
    title: id,
    userId: OWNER,
    hostId: HOST,
    ...overrides,
  });
}

/** Two bots; the first with two agents, one of them with an agent of its own. */
function twoBotsOneWithAgents(): Chats {
  return [
    chatOf("bot-alpha", { title: "Alpha bot", chatKind: "bot", createdAt: 1 }),
    chatOf("bot-beta", { title: "Beta bot", chatKind: "bot", createdAt: 2 }),
    chatOf("agent-one", {
      title: "Agent one",
      parentId: "bot-alpha",
      chatKind: "agent",
      createdAt: 10,
    }),
    chatOf("agent-one-child", {
      title: "Agent one's child",
      parentId: "agent-one",
      chatKind: "agent",
      createdAt: 11,
    }),
    chatOf("agent-two", {
      title: "Agent two",
      parentId: "bot-alpha",
      chatKind: "agent",
      createdAt: 12,
    }),
  ];
}

let queryClient: QueryClient;
let tabId = "";

function warm(chats: Chats): void {
  warmEpic(EPIC_ID, chats);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST);
  // An empty list reads as empty only once the snapshot is in.
  handle.store.setState({ snapshotLoaded: true });
  useDesktopDialogStore.setState({ reportIssueAvailable: true });
  const canvas = useEpicCanvasStore.getState();
  tabId =
    canvas.resolveTabIdForEpic(EPIC_ID) ?? canvas.openEpicTab(EPIC_ID, "Task");
}

function Providers(props: { readonly children: ReactNode }): ReactNode {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <EpicSessionContext.Provider value={handle}>
          <EpicViewTabContext.Provider value={tabId}>
            {props.children}
          </EpicViewTabContext.Provider>
        </EpicSessionContext.Provider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

function setCloudRows(rows: CloudChatSummaryV13[]): void {
  // Fetched after the computer's manifest is first read, whenever that is.
  cloud.result = {
    data: { chats: rows },
    dataUpdatedAt: Date.now() + 60_000,
  };
}

function cloudRow(
  chatId: string,
  extra: Partial<CloudChatSummaryV13>,
): CloudChatSummaryV13 {
  return {
    identity: { taskId: EPIC_ID, chatId, ownerUserId: "dana-user" },
    ownerHostId: "dana-host",
    createdAt: 100,
    visibility: "task",
    title: `Title of ${chatId}`,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 200,
    headSha256: null,
    publishedAt: null,
    throughRecordSeq: null,
    isOwnedByViewer: false,
    ...extra,
  };
}

/** Each group's heading and count, in the order the tab shows them. */
function groupHeadings(): ReadonlyArray<readonly [string, string]> {
  return screen
    .queryAllByTestId("task-panel-agents-group-heading")
    .map((heading) => {
      const spans = heading.querySelectorAll("span");
      return [spans[0].textContent, spans[1].textContent] as const;
    });
}

/** How many guide lines a row's holder draws, one per drawn level. */
function guideCount(holder: HTMLElement): number {
  return within(holder).queryAllByTestId("task-panel-agent-guide").length;
}

/**
 * The flat Agents tab on its own, with what the panel hands it. The panel's
 * Agents view now draws the desktop's tree, so the flat tab is no longer
 * mounted by it.
 */
function FlatAgentsTab(): ReactNode {
  const handle = useOpenEpicHandle();
  const bots = useOpenTaskBots(EPIC_ID);
  const teammateBots = useTeammateTaskBots(EPIC_ID);
  const chats = useOpenTaskChatRows();
  return (
    <TaskChatIndicatorScope epicId={EPIC_ID} chats={chats}>
      <TaskPanelCanvasScreenProvider>
        <TeammateTaskBotsContext value={teammateBots}>
          <TaskPanelAgentsTab
            epicId={EPIC_ID}
            tabId={tabId}
            sessionHostId={handle.hostId}
            bots={bots}
          />
        </TeammateTaskBotsContext>
      </TaskPanelCanvasScreenProvider>
    </TaskChatIndicatorScope>
  );
}

function showAgentsTab(): void {
  render(<FlatAgentsTab />, { wrapper: Providers });
}

function showBotsTab(): void {
  render(
    <SnapshotLoadingProvider
      value={{ snapshotLoaded: true, snapshotFetchError: null }}
    >
      <TaskPanel epicId={EPIC_ID} tabId={tabId} />
    </SnapshotLoadingProvider>,
    { wrapper: Providers },
  );
}

function botRowIds(): string[] {
  return screen
    .queryAllByTestId("task-panel-bot-row")
    .map((row) => row.dataset.chatId ?? "");
}

function pinStoreWithKey(key: string): CapturedVirtualRowPins {
  const store = capturedVirtualRowPinStores.stores.find((candidate) =>
    candidate.getSnapshot().has(key),
  );
  if (store === undefined) throw new Error(`no virtual list holds ${key}`);
  return store;
}

function restoreButton(row: HTMLElement): HTMLButtonElement {
  return within(row).getByRole<HTMLButtonElement>("button", {
    name: "Restore",
  });
}

function waitForFocus(element: HTMLElement): Promise<void> {
  return new Promise((resolve) => {
    element.addEventListener("focus", () => resolve(), { once: true });
  });
}

function PaneActivityProviders(props: {
  readonly children: ReactNode;
}): ReactNode {
  const [focused, setFocused] = useState(true);
  const focusRef = useRef(focused);
  const otherPaneRef = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    focusRef.current = focused;
    if (!focused) otherPaneRef.current?.focus();
  }, [focused]);
  return (
    <PaneFocusProbeContext.Provider value={() => focusRef.current}>
      <PaneSurfaceActivityContext.Provider value={{ visible: true, focused }}>
        <Providers>{props.children}</Providers>
        <button
          ref={otherPaneRef}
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

function setResult(result: Partial<ChatMigrationResult>): void {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  act(() => {
    handle.store.setState({
      chatMigration: {
        generation: "generation-1",
        seq: 1,
        result: { ...DONE, ...result },
        lastFinished: null,
      },
    });
  });
}

/** The agent row of `chatId`, as the element carrying its chat id and powers. */
function agentRow(chatId: string): HTMLElement {
  const row = screen
    .getAllByTestId("task-panel-agent-row")
    .find(
      (entry) =>
        entry.closest<HTMLElement>("[data-chat-id]")?.dataset.chatId === chatId,
    );
  if (row === undefined) throw new Error(`no agent row for ${chatId}`);
  return row;
}

function marked(chatId: string): HTMLElement {
  const holder = agentRow(chatId).closest<HTMLElement>("[data-chat-id]");
  if (holder === null) throw new Error(`no holder for ${chatId}`);
  return holder;
}

function rowIds(): string[] {
  return screen
    .queryAllByTestId("task-panel-agent-row")
    .map(
      (row) => row.closest<HTMLElement>("[data-chat-id]")?.dataset.chatId ?? "",
    );
}

beforeEach(() => {
  capturedVirtualRowPinStores.stores.length = 0;
  chatTreeLayout.reset();
  chatTreeLayout.setViewport(10_000);
  archiveMutations.pending = false;
  archiveMutations.resolvePending = null;
  useLeftPanelStore
    .getState()
    .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.Unarchived);
  useThreadReadStore.setState(useThreadReadStore.getInitialState(), true);
  exposeFocusableLayout();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  answers.byHost.clear();
  setCloudRows([]);
  cloud.cloudRefFor = [];
});

afterEach(() => {
  cleanup();
  restoreFocusableLayout();
  chatTreeLayout.reset();
  resetNegotiatedManifests();
  disposeAllChatSessions();
  coolAllEpics();
  queryClient.clear();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTaskPanelStore.setState(useTaskPanelStore.getInitialState(), true);
  useBotSettingsDialogStore.setState({ target: null });
  useLeftPanelStore
    .getState()
    .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.Unarchived);
  __setHostAgentActivityStateForTests(HOST, {}, "local", null);
  useDesktopDialogStore.setState({ reportIssueAvailable: false });
  act(() => {
    useAppLocalNotificationsStore.getState().reset();
    useAppLocalNotificationsStore.getState().deactivateIdentity();
  });
});

describe("the panel's tabs", () => {
  it("lists Workers right after Bots", () => {
    warm(twoBotsOneWithAgents());
    render(<TaskPanel epicId={EPIC_ID} tabId={tabId} />, {
      wrapper: Providers,
    });

    const labels = screen
      .getAllByRole("tab")
      .map((tab) => tab.getAttribute("aria-label"));
    expect(labels.slice(0, 3)).toEqual(["Bots", "Workers", "Artifacts"]);
    expect(TASK_PANEL_TABS.slice(0, 2)).toEqual(["bots", "agents"]);
    expect(screen.getByTestId("task-panel-tab-agents")).not.toBeNull();
  });

  it("selects the Workers tab when it is pressed, and the Bots tab again when Bots is", () => {
    warm(twoBotsOneWithAgents());
    render(
      <SnapshotLoadingProvider
        value={{ snapshotLoaded: true, snapshotFetchError: null }}
      >
        <TaskPanel epicId={EPIC_ID} tabId={tabId} />
      </SnapshotLoadingProvider>,
      { wrapper: Providers },
    );
    expect(
      screen.getByTestId("task-panel-tab-bots").getAttribute("aria-selected"),
    ).toBe("true");

    fireEvent.mouseDown(screen.getByTestId("task-panel-tab-agents"), {
      button: 0,
    });

    expect(
      screen.getByTestId("task-panel-tab-agents").getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.queryAllByTestId("task-panel-bot-row")).toHaveLength(0);

    fireEvent.mouseDown(screen.getByTestId("task-panel-tab-bots"), {
      button: 0,
    });

    expect(
      screen.getByTestId("task-panel-tab-bots").getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.getAllByTestId("task-panel-bot-row").length).toBeGreaterThan(
      0,
    );
  });
});

/** The panel as the phone's drawer draws it, or as the desktop column does. */
function renderPanel(drawer: boolean): void {
  warm(twoBotsOneWithAgents());
  render(
    <TaskPanelDrawerContext value={drawer ? () => undefined : null}>
      {/* A More view's body is a sidebar panel, which reads the snapshot. */}
      <SnapshotLoadingProvider
        value={{ snapshotLoaded: true, snapshotFetchError: null }}
      >
        <TaskPanel epicId={EPIC_ID} tabId={tabId} />
      </SnapshotLoadingProvider>
    </TaskPanelDrawerContext>,
    { wrapper: Providers },
  );
}

/** The class of the icon a tab draws. */
function iconOf(tab: string): string {
  return (
    screen
      .getByTestId(`task-panel-tab-${tab}`)
      .querySelector("svg")
      ?.getAttribute("class") ?? ""
  );
}

describe("the panel's tab icons and the shown view's name", () => {
  it.each([
    ["the phone's drawer", true],
    ["the desktop column", false],
  ])(
    "draws Workers and Threads with different icons in %s",
    (_where, drawer) => {
      renderPanel(drawer);

      expect(iconOf("agents")).toContain("lucide-bot-message-square");
      expect(iconOf("threads")).toContain("lucide-messages-square");
      expect(iconOf("agents")).not.toBe(iconOf("threads"));
    },
  );

  it("names the shown view at the row's end in the drawer only for a More view", () => {
    renderPanel(true);
    expect(screen.queryByTestId("task-panel-view-name")).toBeNull();

    act(() => {
      useTaskPanelStore.getState().showView(tabId, "files");
    });
    expect(screen.getByTestId("task-panel-view-name").textContent).toBe(
      "Files",
    );

    act(() => {
      useTaskPanelStore.getState().showView(tabId, "agents");
    });
    expect(screen.queryByTestId("task-panel-view-name")).toBeNull();
  });

  it("names no view at the row's end in the desktop column", () => {
    renderPanel(false);
    act(() => {
      useTaskPanelStore.getState().showView(tabId, "files");
    });

    expect(screen.queryByTestId("task-panel-view-name")).toBeNull();
  });
});

describe("the shipping Bots tab's virtual rows", () => {
  it("mounts a bounded window for 3,594 live bots and followed threads", () => {
    const count = 3_594;
    const followedThreadCount = 128;
    const chats: Chats = [
      ...Array.from({ length: count }, (_, index) =>
        chatOf(`bot-${String(index).padStart(3, "0")}`, {
          title: `Bot ${String(index).padStart(3, "0")}`,
          chatKind: "bot",
          createdAt: index + 1,
        }),
      ),
      ...Array.from({ length: followedThreadCount }, (_, index) =>
        chatOf(`thread-${String(index).padStart(3, "0")}`, {
          title: `Thread ${String(index).padStart(3, "0")}`,
          chatKind: "thread",
          threadOf: "bot-000",
          createdAt: count + index + 1,
        }),
      ),
    ];
    warm(chats);
    for (let index = 0; index < followedThreadCount; index += 1) {
      useThreadReadStore
        .getState()
        .setThreadFollowing(`thread-${String(index).padStart(3, "0")}`, true);
    }
    chatTreeLayout.setViewport(240);
    showBotsTab();

    const initialRows = botRowIds();
    expect(initialRows.length).toBeGreaterThan(0);
    expect(initialRows.length).toBeLessThan(count);
    expect(initialRows[0]).toBe("bot-000");
    const initialThreadRows = screen.getAllByTestId("task-panel-thread-row");
    expect(initialThreadRows.length).toBeGreaterThan(0);
    expect(initialRows.length + initialThreadRows.length).toBeLessThan(80);

    chatTreeLayout.scrollTo(11_000);

    const scrolledRows = botRowIds();
    expect(scrolledRows.length).toBeLessThan(count);
    expect(scrolledRows).not.toEqual(initialRows);
    expect(scrolledRows).toContain("bot-150");
    expect(
      scrolledRows.length +
        screen.queryAllByTestId("task-panel-thread-row").length,
    ).toBeLessThan(80);
    expect(scrolledRows).toEqual(
      [...scrolledRows].sort((left, right) => left.localeCompare(right)),
    );
  });

  it("pins pending Restore while scrolled away and remounts its row after a tab switch", async () => {
    const count = 100;
    warm(
      Array.from({ length: count }, (_, index) =>
        chatOf(`archived-${String(index).padStart(3, "0")}`, {
          title: `Archived ${String(index).padStart(3, "0")}`,
          chatKind: "bot",
          archivedAt: count - index,
          createdAt: index + 1,
        }),
      ),
    );
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    handle.store.setState({ permissionRole: "owner" });
    recordNegotiatedHostMethods(HOST, [SET_CHAT_ARCHIVED_METHOD]);
    useLeftPanelStore
      .getState()
      .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.Archived);
    archiveMutations.pending = true;
    chatTreeLayout.setViewport(240);
    showBotsTab();
    chatTreeLayout.scrollTo(2_000);
    const targetRow = screen
      .getAllByTestId("task-panel-archived-bot-row")
      .find((row) => row.dataset.chatId === "archived-040");
    if (targetRow === undefined)
      throw new Error("scrolled archived bot missing");
    const restore = restoreButton(targetRow);
    const originalRow = targetRow;

    fireEvent.click(restore);
    await waitFor(() => expect(restore.disabled).toBe(true));
    chatTreeLayout.scrollTo(0);
    expect(originalRow.isConnected).toBe(true);
    chatTreeLayout.scrollTo(2_000);

    const pendingRow = screen
      .getAllByTestId("task-panel-archived-bot-row")
      .find((row) => row.dataset.chatId === "archived-040");
    if (pendingRow === undefined) throw new Error("pending bot row is missing");
    await waitFor(() => expect(restoreButton(pendingRow).disabled).toBe(true));
    fireEvent.mouseDown(screen.getByTestId("task-panel-tab-agents"), {
      button: 0,
    });
    expect(originalRow.isConnected).toBe(false);
    fireEvent.mouseDown(screen.getByTestId("task-panel-tab-bots"), {
      button: 0,
    });
    chatTreeLayout.scrollTo(2_000);
    const returnedRow = screen
      .getAllByTestId("task-panel-archived-bot-row")
      .find((row) => row.dataset.chatId === "archived-040");
    if (returnedRow === undefined) {
      throw new Error("pending bot row is missing after tab switch");
    }
    expect(returnedRow).not.toBe(originalRow);
    expect(restoreButton(returnedRow).disabled).toBe(true);
    const complete = archiveMutations.resolvePending;
    if (complete === null) throw new Error("restore mutation is not pending");
    act(() => complete());
    await waitFor(() =>
      expect(restoreButton(returnedRow).disabled).toBe(false),
    );
  });

  it("returns focus to a bot's settings trigger after its row scrolls away", async () => {
    warm(
      Array.from({ length: 120 }, (_, index) =>
        chatOf(`bot-${String(index).padStart(3, "0")}`, {
          title: `Bot ${String(index).padStart(3, "0")}`,
          chatKind: "bot",
          createdAt: index + 1,
        }),
      ),
    );
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    handle.store.setState({ permissionRole: "owner" });
    chatTreeLayout.setViewport(240);
    chatTreeLayout.scrollTo(960);
    render(
      <>
        <TaskPanel epicId={EPIC_ID} tabId={tabId} />
        <BotSettingsDialogMount epicId={EPIC_ID} />
      </>,
      { wrapper: Providers },
    );
    const settingsBot = screen
      .getAllByTestId("task-panel-bot-row")
      .find((row) => row.dataset.chatId === "bot-020");
    if (settingsBot === undefined) throw new Error("settings bot is missing");
    const trigger = within(settingsBot).getByRole("button", {
      name: "Bot settings",
    });
    const user = userEvent.setup();

    await user.click(trigger);
    await screen.findByRole("dialog");
    chatTreeLayout.scrollTo(4_800);
    expect(botRowIds()).toContain("bot-020");
    const returnedFocus = waitForFocus(trigger);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await returnedFocus;
    expect(document.activeElement).toBe(trigger);
  });

  it("retains Settings, pending Restore and focused-row pins through Suspense, then releases them on list unmount", async () => {
    const liveCount = 80;
    const archivedCount = 80;
    warm([
      ...Array.from({ length: liveCount }, (_, index) =>
        chatOf(`bot-${String(index).padStart(3, "0")}`, {
          title: `Bot ${String(index).padStart(3, "0")}`,
          chatKind: "bot",
          createdAt: index + 1,
        }),
      ),
      ...Array.from({ length: archivedCount }, (_, index) =>
        chatOf(`archived-${String(index).padStart(3, "0")}`, {
          title: `Archived ${String(index).padStart(3, "0")}`,
          chatKind: "bot",
          archivedAt: archivedCount - index,
          createdAt: liveCount + index + 1,
        }),
      ),
    ]);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    handle.store.setState({ permissionRole: "owner" });
    recordNegotiatedHostMethods(HOST, [SET_CHAT_ARCHIVED_METHOD]);
    useLeftPanelStore
      .getState()
      .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.All);
    archiveMutations.pending = true;
    chatTreeLayout.setViewport(240);
    chatTreeLayout.scrollTo(liveCount * 48 + 2_000);

    const panelTree = (
      state: "visible" | "suspended" | "unmounted",
    ): ReactNode => (
      <StrictMode>
        <SnapshotLoadingProvider
          value={{ snapshotLoaded: true, snapshotFetchError: null }}
        >
          <>
            <Suspense
              fallback={<div data-testid="task-panel-suspense-fallback" />}
            >
              {state === "unmounted" ? null : (
                <TaskPanel epicId={EPIC_ID} tabId={tabId} />
              )}
              <SuspendWhile active={state === "suspended"} />
            </Suspense>
            <BotSettingsDialogMount epicId={EPIC_ID} />
          </>
        </SnapshotLoadingProvider>
      </StrictMode>
    );
    const view = render(panelTree("visible"), { wrapper: Providers });
    let restoreRow: HTMLElement | undefined;
    for (
      let offset = liveCount * 48 + 1_600;
      offset <= liveCount * 48 + 3_000;
      offset += 240
    ) {
      chatTreeLayout.scrollTo(offset);
      restoreRow = screen
        .queryAllByTestId("task-panel-archived-bot-row")
        .find((row) => row.dataset.chatId === "archived-040");
      if (restoreRow !== undefined) break;
    }
    if (restoreRow === undefined) {
      throw new Error("the pending Restore row is not in the virtual window");
    }
    const restore = restoreButton(restoreRow);
    await userEvent.setup().click(restore);
    await waitFor(() => expect(restore.disabled).toBe(true));
    const restoreKey = "archived:archived-040";
    const settingsKey = "bot:bot-020";
    const pinStore = pinStoreWithKey(restoreKey);
    expect(pinStore.getSnapshot().has(restoreKey)).toBe(true);

    chatTreeLayout.scrollTo(960);
    const settingsBot = screen
      .getAllByTestId("task-panel-bot-row")
      .find((row) => row.dataset.chatId === "bot-020");
    if (settingsBot === undefined) throw new Error("settings bot is missing");
    const trigger = within(settingsBot).getByRole("button", {
      name: "Bot settings",
    });
    await userEvent.setup().click(trigger);
    await screen.findByRole("dialog");
    expect(pinStore.getSnapshot().has(settingsKey)).toBe(true);
    await act(() => {
      view.rerender(panelTree("suspended"));
      return Promise.resolve();
    });
    await screen.findByTestId("task-panel-suspense-fallback");
    expect(screen.queryByRole("dialog")).not.toBeNull();
    expect(pinStore.getSnapshot().has(settingsKey)).toBe(true);
    expect(pinStore.getSnapshot().has(restoreKey)).toBe(true);

    view.rerender(panelTree("visible"));
    await waitFor(() =>
      expect(screen.queryByTestId("task-panel-suspense-fallback")).toBeNull(),
    );
    expect(screen.queryByRole("dialog")).not.toBeNull();
    expect(pinStore.getSnapshot().has(settingsKey)).toBe(true);
    expect(pinStore.getSnapshot().has(restoreKey)).toBe(true);

    act(() => closeBotSettings());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    chatTreeLayout.scrollTo(960);
    const focusedBot = screen
      .getAllByTestId("task-panel-bot-row")
      .find((row) => row.dataset.chatId === "bot-021");
    if (focusedBot === undefined) throw new Error("focus bot is missing");
    const focusTrigger = within(focusedBot).getByRole("button", {
      name: "Bot 021",
    });
    act(() => focusTrigger.focus());
    expect(document.activeElement).toBe(focusTrigger);
    const focusKey = "bot:bot-021";
    await waitFor(() =>
      expect(pinStore.getSnapshot().has(focusKey)).toBe(true),
    );

    await act(() => {
      view.rerender(panelTree("suspended"));
      return Promise.resolve();
    });
    await screen.findByTestId("task-panel-suspense-fallback");
    expect(pinStore.getSnapshot().has(focusKey)).toBe(false);
    expect(pinStore.getSnapshot().has(restoreKey)).toBe(true);

    view.rerender(panelTree("visible"));
    await waitFor(() =>
      expect(screen.queryByTestId("task-panel-suspense-fallback")).toBeNull(),
    );
    expect(document.activeElement).toBe(focusTrigger);
    expect(pinStore.getSnapshot().has(focusKey)).toBe(true);
    expect(pinStore.getSnapshot().has(restoreKey)).toBe(true);

    chatTreeLayout.scrollTo(960);
    const settingsBotAgain = screen
      .getAllByTestId("task-panel-bot-row")
      .find((row) => row.dataset.chatId === "bot-020");
    if (settingsBotAgain === undefined)
      throw new Error("settings bot is missing after reveal");
    await userEvent.setup().click(
      within(settingsBotAgain).getByRole("button", {
        name: "Bot settings",
      }),
    );
    await screen.findByRole("dialog");
    const settingsDialog = screen.getByRole("dialog");
    expect(pinStore.getSnapshot().has(settingsKey)).toBe(true);

    view.rerender(panelTree("unmounted"));
    expect(screen.getByRole("dialog")).toBe(settingsDialog);
    await waitFor(() => expect(pinStore.getSnapshot().size).toBe(0));
    expect(screen.getByRole("dialog")).toBe(settingsDialog);

    const completeRestore = archiveMutations.resolvePending;
    if (completeRestore === null)
      throw new Error("the Restore mutation is not pending");
    act(() => completeRestore());
    act(() => closeBotSettings());
    archiveMutations.pending = false;
  });

  it("releases a bot row lease when settings close after pane defocus", async () => {
    warm(
      Array.from({ length: 120 }, (_, index) =>
        chatOf(`bot-${String(index).padStart(3, "0")}`, {
          title: `Bot ${String(index).padStart(3, "0")}`,
          chatKind: "bot",
          createdAt: index + 1,
        }),
      ),
    );
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    handle.store.setState({ permissionRole: "owner" });
    chatTreeLayout.setViewport(240);
    chatTreeLayout.scrollTo(960);
    render(
      <>
        <TaskPanel epicId={EPIC_ID} tabId={tabId} />
        <BotSettingsDialogMount epicId={EPIC_ID} />
      </>,
      { wrapper: PaneActivityProviders },
    );
    const settingsBot = screen
      .getAllByTestId("task-panel-bot-row")
      .find((row) => row.dataset.chatId === "bot-020");
    if (settingsBot === undefined) throw new Error("settings bot is missing");
    await userEvent
      .setup()
      .click(within(settingsBot).getByRole("button", { name: "Bot settings" }));
    await screen.findByRole("dialog");
    const pinStore = pinStoreWithKey("bot:bot-020");
    expect(pinStore.getSnapshot().has("bot:bot-020")).toBe(true);
    chatTreeLayout.scrollTo(4_800);
    expect(botRowIds()).toContain("bot-020");
    fireEvent.click(screen.getByTestId("pane-focus-toggle"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(
      screen.getByTestId("pane-focus-toggle"),
    );
    expect(botRowIds()).toContain("bot-020");
    expect(pinStore.getSnapshot().has("bot:bot-020")).toBe(true);
    fireEvent.click(screen.getByTestId("pane-focus-toggle"));
    await screen.findByRole("dialog");
    expect(botRowIds()).toContain("bot-020");
    fireEvent.click(screen.getByTestId("pane-focus-toggle"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    act(() => closeBotSettings());

    await waitFor(() => expect(botRowIds()).not.toContain("bot-020"));
  });

  it("moves keyboard focus past archived rows without Restore", async () => {
    const count = 240;
    warm(
      Array.from({ length: count }, (_, index) =>
        chatOf(`archived-${String(index).padStart(3, "0")}`, {
          title: `Archived ${String(index).padStart(3, "0")}`,
          chatKind: "bot",
          archivedAt: count - index,
          createdAt: index + 1,
        }),
      ),
    );
    useLeftPanelStore
      .getState()
      .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.Archived);
    chatTreeLayout.setViewport(240);
    showBotsTab();
    const region = screen.getByTestId("task-panel-bots");
    const parent = region.parentElement;
    if (parent === null) throw new Error("Bots region has no scroll parent");
    const outside = document.createElement("button");
    parent.insertBefore(outside, region.nextSibling);
    const addBot = screen.getByRole("button", { name: "Add a bot" });
    const user = userEvent.setup();
    expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
    expect(
      screen.getAllByTestId("task-panel-archived-bot-row").length,
    ).toBeLessThan(count);

    addBot.focus();
    await user.tab();

    expect(document.activeElement).toBe(outside);
    expect(
      chatTreeLayout.scrollRequests().every((offset) => offset === 0),
    ).toBe(true);
  });
});

describe("the Workers tab's list", () => {
  it("shows each bot's agents under the bot's heading with their count, indented by depth, and skips a bot with none", () => {
    warm(twoBotsOneWithAgents());
    showAgentsTab();

    const body = screen.getByTestId("task-panel-agents");
    expect(within(body).getByText("Alpha bot")).not.toBeNull();
    expect(within(body).getByText("3")).not.toBeNull();
    expect(within(body).queryByText("Beta bot")).toBeNull();
    expect(rowIds()).toEqual(["agent-one", "agent-one-child", "agent-two"]);
    // Depth is the holder's `data-depth`, drawn as one guide line per level.
    expect(marked("agent-one").dataset.depth).toBe("0");
    expect(guideCount(marked("agent-one"))).toBe(0);
    expect(marked("agent-one-child").dataset.depth).toBe("1");
    expect(guideCount(marked("agent-one-child"))).toBe(1);
    expect(marked("agent-two").dataset.depth).toBe("0");
    expect(guideCount(marked("agent-two"))).toBe(0);
  });

  it("says No workers yet, and what makes them, when the task has none", () => {
    warm([
      chatOf("bot-alpha", { title: "Alpha bot", chatKind: "bot" }),
      chatOf("bot-beta", { title: "Beta bot", chatKind: "bot" }),
    ]);
    showAgentsTab();

    const body = screen.getByTestId("task-panel-agents");
    expect(rowIds()).toEqual([]);
    expect(body.textContent).toBe(
      "No workers yet. Bots start workers when they need help.",
    );
  });

  it("leaves out an archived agent and everything under it", () => {
    warm([
      ...twoBotsOneWithAgents(),
      chatOf("agent-gone", {
        parentId: "bot-beta",
        chatKind: "agent",
        archivedAt: 5,
      }),
    ]);
    showAgentsTab();

    expect(rowIds()).toEqual(["agent-one", "agent-one-child", "agent-two"]);
  });

  it("offers no way to make an agent", () => {
    warm(twoBotsOneWithAgents());
    showAgentsTab();

    const body = screen.getByTestId("task-panel-agents");
    expect(
      within(body).queryByRole("button", { name: /new|add|create/i }),
    ).toBeNull();
    for (const row of screen.getAllByTestId("task-panel-agent-row")) {
      expect(row.tagName.toLowerCase()).toBe("button");
    }
  });
});

describe("an agent's state, as a bot's row says it", () => {
  it("says Idle with no mark for an agent doing nothing", () => {
    warm(twoBotsOneWithAgents());
    showAgentsTab();

    const row = agentRow("agent-two");
    expect(within(row).getByText(/^Idle/)).not.toBeNull();
    expect(row.querySelector("svg")).toBeNull();
  });

  it("says Working while its host says it works", () => {
    warm(twoBotsOneWithAgents());
    act(() => {
      __setHostAgentActivityStateForTests(
        HOST,
        { [EPIC_ID]: { working: ["agent-two"], turn: ["agent-two"] } },
        "local",
        null,
      );
    });
    showAgentsTab();

    expect(within(agentRow("agent-two")).getByText("Working")).not.toBeNull();
    expect(within(agentRow("agent-one")).queryByText("Working")).toBeNull();
  });

  it("says Needs you for an agent whose live chat holds a pending approval, over Working", () => {
    warm(twoBotsOneWithAgents());
    act(() => {
      __setHostAgentActivityStateForTests(
        HOST,
        { [EPIC_ID]: { working: ["agent-two"], turn: ["agent-two"] } },
        "local",
        null,
      );
    });
    holdChatSession({
      epicId: EPIC_ID,
      chatId: "agent-two",
      connectionStatus: "open",
      pendingApprovals: [pendingApproval("approval-1")],
    });
    showAgentsTab();

    expect(
      within(agentRow("agent-two")).getByText(/^Needs you/),
    ).not.toBeNull();
    expect(within(agentRow("agent-two")).queryByText("Working")).toBeNull();
  });

  it("says Failed for an agent whose host reports an unread failed turn", () => {
    answers.byHost.set(HOST, {
      epics: {},
      chats: { "agent-two": FAILED_TURN },
      complete: true,
    });
    warm(twoBotsOneWithAgents());
    showAgentsTab();

    expect(within(agentRow("agent-two")).getByText("Failed")).not.toBeNull();
    expect(within(agentRow("agent-one")).queryByText("Failed")).toBeNull();
  });
});

describe("an agent the task's chats are being updated under", () => {
  /** The task with a kind-less agent (read by its position) beside a stated one. */
  function warmWithKindlessAgent(): void {
    warm([
      chatOf("bot-alpha", { title: "Alpha bot", chatKind: "bot" }),
      chatOf("stated-agent", {
        parentId: "bot-alpha",
        chatKind: "agent",
        createdAt: 5,
      }),
      chatOf("kindless-agent", { parentId: "bot-alpha", createdAt: 6 }),
    ]);
  }

  it("shows the lock and Not ready yet in place of its state for a kind-less agent with no update result, and none on a stated one", () => {
    warmWithKindlessAgent();
    showAgentsTab();

    expect(marked("kindless-agent").dataset.chatPowers).toBe("unknown");
    expect(
      within(agentRow("kindless-agent")).getByText("Not ready yet"),
    ).not.toBeNull();
    expect(within(agentRow("kindless-agent")).queryByText(/^Idle/)).toBeNull();
    expect(agentRow("kindless-agent").querySelector("svg")).not.toBeNull();
    expect(marked("stated-agent").dataset.chatPowers).toBe("full");
    expect(
      within(agentRow("stated-agent")).queryByText("Not ready yet"),
    ).toBeNull();
  });

  it("says Read-only until updated while the task's chats are being updated", () => {
    warmWithKindlessAgent();
    showAgentsTab();
    setResult({ kindlessAreUpdating: true });

    expect(marked("kindless-agent").dataset.chatPowers).toBe("updating");
    expect(
      within(agentRow("kindless-agent")).getByText("Read-only until updated"),
    ).not.toBeNull();
  });

  it("is no button and offers Report for an agent set aside, with the line Couldn't be updated", () => {
    warmWithKindlessAgent();
    showAgentsTab();
    setResult({
      setAsideChatIds: [{ ownerUserId: OWNER, chatId: "kindless-agent" }],
    });

    const row = agentRow("kindless-agent");
    expect(marked("kindless-agent").dataset.chatPowers).toBe("set-aside");
    expect(row.tagName.toLowerCase()).not.toBe("button");
    expect(within(row).getByText("Couldn't be updated")).not.toBeNull();
    expect(within(row).getByRole("button")).not.toBeNull();
    fireEvent.click(within(row).getByText("kindless-agent"));
    expect(openChatTiles()).toEqual([]);
  });
});

/** A task with the person's two bots, one with an agent. */
function warmWithOutsideAgents(): void {
  warm([
    chatOf("bot-alpha", { title: "Alpha bot", chatKind: "bot", createdAt: 1 }),
    chatOf("agent-one", {
      title: "Agent one",
      parentId: "bot-alpha",
      chatKind: "agent",
      createdAt: 10,
    }),
    chatOf("bot-gone", {
      title: "Gone bot",
      chatKind: "bot",
      createdAt: 2,
      archivedAt: 9,
    }),
    chatOf("agent-of-gone", {
      title: "Agent of a gone bot",
      parentId: "bot-gone",
      chatKind: "agent",
      createdAt: 11,
    }),
  ]);
}

describe("the agents only the cloud lists, and the ones under no listed bot", () => {
  const THEIR_BOT = cloudRow("their-bot", { chatKind: "bot" });
  const THEIR_AGENT = cloudRow("their-agent", {
    chatKind: "agent",
    parentChatId: "their-bot",
  });
  const MY_CLOUD_AGENT = cloudRow("my-cloud-agent", {
    chatKind: "agent",
    parentChatId: "bot-alpha",
    identity: { taskId: EPIC_ID, chatId: "my-cloud-agent", ownerUserId: OWNER },
    ownerHostId: "host-elsewhere",
    isOwnedByViewer: true,
  });
  const LOOSE_AGENT = cloudRow("loose-agent", {
    chatKind: "agent",
    parentChatId: "not-held",
  });

  it("lists the person's bots' groups first, then a teammate's bot's, then one last group Workers, each with its count", () => {
    warmWithOutsideAgents();
    setCloudRows([THEIR_AGENT, THEIR_BOT, MY_CLOUD_AGENT, LOOSE_AGENT]);
    showAgentsTab();

    expect(groupHeadings()).toEqual([
      ["Alpha bot", "2"],
      ["Title of their-bot", "1"],
      ["Workers", "2"],
    ]);
    expect(
      screen
        .getAllByTestId("task-panel-cloud-agent-row")
        .map((row) =>
          row.closest("[data-chat-id]")?.getAttribute("data-chat-id"),
        ),
    ).toEqual(["my-cloud-agent", "their-agent", "loose-agent"]);
    expect(rowIds()).toEqual(["agent-one", "agent-of-gone"]);
  });

  it("lists the unplaced local agents before the cloud's in the last group, and leaves the group out when there are none", () => {
    warmWithOutsideAgents();
    setCloudRows([LOOSE_AGENT]);
    showAgentsTab();

    const lastGroup = screen.getAllByTestId("task-panel-agents-group").at(-1);
    expect(
      Array.from(lastGroup?.querySelectorAll("[data-chat-id]") ?? []).map(
        (row) => row.getAttribute("data-chat-id"),
      ),
    ).toEqual(["agent-of-gone", "loose-agent"]);

    cleanup();
    coolAllEpics();
    warm(twoBotsOneWithAgents());
    setCloudRows([]);
    showAgentsTab();
    expect(groupHeadings().map(([label]) => label)).not.toContain("Workers");
  });

  it("marks a teammate's agent with the Bots tab's words for a teammate's bot, and the person's own cloud agent with none", () => {
    warmWithOutsideAgents();
    setCloudRows([THEIR_BOT, THEIR_AGENT, MY_CLOUD_AGENT]);
    showAgentsTab();

    const rows = screen.getAllByTestId("task-panel-cloud-agent-row");
    const theirs = rows.find((row) =>
      row.textContent.includes("Title of their-agent"),
    );
    const mine = rows.find((row) =>
      row.textContent.includes("Title of my-cloud-agent"),
    );
    expect(
      within(theirs as HTMLElement).getByText(
        "On Dana's computer, not reachable from here. Opens read-only from the last published copy.",
      ),
    ).not.toBeNull();
    expect(
      within(mine as HTMLElement).queryByText(/not reachable from here/),
    ).toBeNull();
  });

  it("marks a teammate's agent its computer has not labelled with Not updated yet, under their unlabelled bot", () => {
    recordNegotiatedHostManifest(
      HOST,
      manifestOf(BRANCH_COMPUTER_METHODS, {
        "epic.listCloudChats": { major: 1, minor: 3 },
      }),
    );
    warmWithOutsideAgents();
    setCloudRows([
      cloudRow("their-top", {}),
      cloudRow("their-unlabelled-agent", { parentChatId: "their-top" }),
    ]);
    showAgentsTab();

    const rows = screen.getAllByTestId("task-panel-cloud-agent-row");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain("Title of their-unlabelled-agent");
    expect(
      within(rows[0]).getByTestId("task-panel-not-updated").textContent,
    ).toBe("Not updated yet");
    expect(groupHeadings()).toContainEqual(["Title of their-top", "1"]);
  });

  it("leaves out a team computer's agent, an archived one, and one that states no kind", () => {
    warmWithOutsideAgents();
    setCloudRows([
      cloudRow("sandbox-agent", {
        chatKind: "agent",
        parentChatId: "bot-alpha",
        identity: {
          taskId: EPIC_ID,
          chatId: "sandbox-agent",
          ownerUserId: "env_team",
        },
      }),
      cloudRow("archived-agent", {
        chatKind: "agent",
        parentChatId: "bot-alpha",
        isArchived: true,
      }),
      cloudRow("kindless-chat", { parentChatId: "bot-alpha" }),
    ]);
    showAgentsTab();

    expect(screen.queryAllByTestId("task-panel-cloud-agent-row")).toEqual([]);
    expect(groupHeadings()).toEqual([
      ["Alpha bot", "1"],
      ["Workers", "1"],
    ]);
  });

  it("opens a cloud agent in the side pane through the shared cloud open, once however often it is pressed", () => {
    warmWithOutsideAgents();
    setCloudRows([THEIR_BOT, THEIR_AGENT]);
    showAgentsTab();

    const row = screen.getByTestId("task-panel-cloud-agent-row");
    fireEvent.click(row);
    fireEvent.click(row);

    expect(cloud.cloudRefFor.map((entry) => entry.chatId)).toContain(
      "their-agent",
    );
    expect(cloud.cloudRefFor[0]).toEqual({
      chatId: "their-agent",
      name: "Title of their-agent",
    });
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvas === undefined || canvas.root === null)
      throw new Error("no canvas");
    const sidePane = collectPanes(canvas.root).filter(
      (pane) => pane.role === "threads",
    );
    expect(sidePane).toHaveLength(1);
    expect(
      sidePane[0].tabInstanceIds.map(
        (id) => canvas.tilesByInstanceId[id]?.name,
      ),
    ).toEqual(["Title of their-agent"]);
  });
});

/** Two bots with agents, one of them working: Alpha's `agent-two`. */
function warmTwoBotsWithAWorkingAgent(): void {
  warm([
    ...twoBotsOneWithAgents(),
    chatOf("agent-beta", {
      title: "Agent beta",
      parentId: "bot-beta",
      chatKind: "agent",
      createdAt: 13,
    }),
  ]);
  act(() => {
    __setHostAgentActivityStateForTests(
      HOST,
      { [EPIC_ID]: { working: ["agent-two"], turn: ["agent-two"] } },
      "local",
      null,
    );
  });
}

function pickerTrigger(): HTMLElement {
  return screen.getByTestId("task-panel-agents-bot-picker");
}

/** Opens the bot picker and presses the option that reads `label`. */
function pickBot(label: string): void {
  fireEvent.keyDown(pickerTrigger(), { key: "Enter" });
  const option = screen
    .getAllByTestId("task-panel-agents-bot-option")
    .find((entry) => entry.textContent.startsWith(label));
  if (option === undefined) throw new Error(`no picker option ${label}`);
  fireEvent.click(option);
}

function pressWorking(): void {
  fireEvent.click(screen.getByTestId("task-panel-agents-working"));
}

function headingOf(label: string): HTMLElement {
  const heading = screen
    .getAllByTestId("task-panel-agents-group-heading")
    .find((entry) => entry.textContent.startsWith(label));
  if (heading === undefined) throw new Error(`no heading ${label}`);
  return heading;
}

describe("narrowing the Workers tab", () => {
  it("lists every bot's count in the picker, and a picked bot narrows the list to its group", () => {
    warmTwoBotsWithAWorkingAgent();
    showAgentsTab();
    expect(rowIds()).toEqual([
      "agent-one",
      "agent-one-child",
      "agent-two",
      "agent-beta",
    ]);
    expect(pickerTrigger().textContent).toContain("All bots");

    fireEvent.keyDown(pickerTrigger(), { key: "Enter" });
    expect(
      screen
        .getAllByTestId("task-panel-agents-bot-option")
        .map((option) => option.textContent),
    ).toEqual(["All bots· 4", "Alpha bot· 3", "Beta bot· 1"]);
    fireEvent.click(screen.getAllByTestId("task-panel-agents-bot-option")[2]);

    expect(rowIds()).toEqual(["agent-beta"]);
    expect(groupHeadings()).toEqual([["Beta bot", "1"]]);
    expect(pickerTrigger().textContent).toContain("Beta bot");
  });

  it("keeps the choice for the same view tab across an unmount, and not for another tab", () => {
    warmTwoBotsWithAWorkingAgent();
    showAgentsTab();
    pickBot("Beta bot");
    pressWorking();
    expect(useTaskPanelStore.getState().agentsViewByTabId[tabId]).toEqual({
      bot: "bot-beta",
      working: true,
      folded: [],
    });

    cleanup();
    showAgentsTab();
    expect(pickerTrigger().textContent).toContain("Beta bot");
    expect(
      screen
        .getByTestId("task-panel-agents-working")
        .getAttribute("aria-checked"),
    ).toBe("true");

    cleanup();
    const first = tabId;
    tabId = "another-view-tab";
    showAgentsTab();
    expect(pickerTrigger().textContent).toContain("All bots");
    expect(
      screen
        .getByTestId("task-panel-agents-working")
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(rowIds()).toEqual([
      "agent-one",
      "agent-one-child",
      "agent-two",
      "agent-beta",
    ]);
    expect(useTaskPanelStore.getState().agentsViewByTabId[first]?.bot).toBe(
      "bot-beta",
    );
  });

  it("shows only working agents under Working, hiding idle ones and a group with none, and keeps each picker count", () => {
    warmTwoBotsWithAWorkingAgent();
    showAgentsTab();

    pressWorking();

    expect(rowIds()).toEqual(["agent-two"]);
    expect(groupHeadings()).toEqual([["Alpha bot", "1"]]);
    fireEvent.keyDown(pickerTrigger(), { key: "Enter" });
    expect(
      screen
        .getAllByTestId("task-panel-agents-bot-option")
        .map((option) => option.textContent),
    ).toEqual(["All bots· 4", "Alpha bot· 3", "Beta bot· 1"]);
  });

  it("says No workers are working when none works, with the filter still there to turn it off", () => {
    warm(twoBotsOneWithAgents());
    showAgentsTab();

    pressWorking();

    const body = screen.getByTestId("task-panel-agents");
    expect(rowIds()).toEqual([]);
    expect(within(body).getByText("No workers are working.")).not.toBeNull();
    expect(screen.queryAllByTestId("task-panel-agents-group-heading")).toEqual(
      [],
    );
    pressWorking();
    expect(rowIds()).toHaveLength(3);
    expect(within(body).queryByText("No workers are working.")).toBeNull();
  });

  it("folds a group on a press of its heading and unfolds it on the next, keeping the count", () => {
    warmTwoBotsWithAWorkingAgent();
    showAgentsTab();
    const heading = headingOf("Alpha bot");
    expect(heading.getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(heading);

    expect(headingOf("Alpha bot").getAttribute("aria-expanded")).toBe("false");
    expect(rowIds()).toEqual(["agent-beta"]);
    expect(groupHeadings()).toEqual([
      ["Alpha bot", "3"],
      ["Beta bot", "1"],
    ]);

    fireEvent.click(headingOf("Alpha bot"));

    expect(headingOf("Alpha bot").getAttribute("aria-expanded")).toBe("true");
    expect(rowIds()).toHaveLength(4);
  });
});

describe("Reveal in sidebar on an agent the view hides", () => {
  function reveal(chatId: string): void {
    act(() => {
      requestSidebarNodeReveal(tabId, chatId);
    });
  }

  function expectServed(chatId: string): void {
    expect(rowIds()).toContain(chatId);
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[tabId],
    ).toBeUndefined();
  }

  it("unfolds the group of an agent in a folded group", () => {
    warmTwoBotsWithAWorkingAgent();
    showAgentsTab();
    fireEvent.click(headingOf("Alpha bot"));
    expect(rowIds()).not.toContain("agent-one");

    reveal("agent-one");

    expectServed("agent-one");
    expect(headingOf("Alpha bot").getAttribute("aria-expanded")).toBe("true");
    expect(useTaskPanelStore.getState().agentsViewByTabId[tabId]).toEqual(
      DEFAULT_AGENTS_VIEW,
    );
  });

  it("shows every bot again for an agent in the group of an unpicked bot", () => {
    warmTwoBotsWithAWorkingAgent();
    showAgentsTab();
    pickBot("Beta bot");
    expect(rowIds()).toEqual(["agent-beta"]);

    reveal("agent-two");

    expectServed("agent-two");
    expect(pickerTrigger().textContent).toContain("All bots");
    expect(
      useTaskPanelStore.getState().agentsViewByTabId[tabId]?.bot,
    ).toBeNull();
  });

  it("turns Working off for an agent that is not working, and keeps it on for one that is", () => {
    warmTwoBotsWithAWorkingAgent();
    showAgentsTab();
    pressWorking();
    expect(rowIds()).toEqual(["agent-two"]);

    reveal("agent-two");
    expectServed("agent-two");
    expect(useTaskPanelStore.getState().agentsViewByTabId[tabId]?.working).toBe(
      true,
    );

    reveal("agent-beta");

    expectServed("agent-beta");
    expect(useTaskPanelStore.getState().agentsViewByTabId[tabId]?.working).toBe(
      false,
    );
    expect(rowIds()).toContain("agent-one");
  });
});

/** The chat tiles open in the task's canvas, as `[chat id, name, host id]`. */
function openChatTiles(): ReadonlyArray<readonly [string, string, string]> {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error("no canvas");
  return Object.values(canvas.tilesByInstanceId).flatMap((ref) =>
    ref !== undefined && ref.type === "chat"
      ? [[ref.id, ref.name, ref.hostId] as const]
      : [],
  );
}

/** Each pane of the task's canvas: its role and the chat ids of its tabs. */
function panesOfCanvas(): ReadonlyArray<readonly [string, string[]]> {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined || canvas.root === null) return [];
  return collectPanes(canvas.root).map((pane) => [
    pane.role ?? "none",
    pane.tabInstanceIds.flatMap((instanceId) => {
      const ref = canvas.tilesByInstanceId[instanceId];
      return ref !== undefined && ref.type === "chat" ? [ref.id] : [];
    }),
  ]);
}

describe("pressing an agent's row", () => {
  it("opens the agent's chat as a tab of the task's canvas, once however often it is pressed", () => {
    warm(twoBotsOneWithAgents());
    showAgentsTab();
    expect(openChatTiles()).toEqual([]);

    fireEvent.click(agentRow("agent-two"));
    fireEvent.click(agentRow("agent-two"));

    expect(openChatTiles()).toEqual([["agent-two", "Agent two", HOST]]);
  });

  it("opens it beside the bot, in the side pane, and leaves the bots pane as it was", () => {
    warm(twoBotsOneWithAgents());
    useEpicCanvasStore.getState().openBotsPaneTileInTab(tabId, {
      id: "bot-alpha",
      instanceId: "inst-bot-alpha",
      type: "chat",
      name: "Alpha bot",
      hostId: HOST,
    });
    showAgentsTab();

    fireEvent.click(agentRow("agent-one"));
    fireEvent.click(agentRow("agent-two"));

    expect(panesOfCanvas()).toEqual([
      ["bots", ["bot-alpha"]],
      ["threads", ["agent-one", "agent-two"]],
    ]);
  });
});
