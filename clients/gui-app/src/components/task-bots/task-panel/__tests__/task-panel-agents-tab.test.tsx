/**
 * The task panel's Agents tab, in the real panel over a real open-epic
 * session: the tab sits right after Bots, lists each bot's agents under the
 * bot's heading with their count, says each agent's state as a bot's row says
 * it, marks a read-only or set-aside agent as the Bots tab does, offers no way
 * to make an agent, and opens an agent's chat on a press.
 */
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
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
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { chatTreeLayout } from "@/__tests__/chat-tree-virtual-layout";
import { userEvent } from "@testing-library/user-event";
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
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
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
  DEFAULT_AGENTS_VIEW,
  TASK_PANEL_TABS,
  useTaskPanelStore,
} from "@/stores/task-bots/task-panel-store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import {
  PaneFocusProbeContext,
  PaneSurfaceActivityContext,
} from "@/components/epic-tabs/pane-visibility-context";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import { TaskPanel } from "../task-panel";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { TaskPanelDrawerContext } from "../task-panel-drawer-context";
import { revealChatInTaskPanel } from "../task-panel-reveal";
import { SET_CHAT_ARCHIVED_METHOD } from "@/hooks/epic/use-chat-archive-support";
import { BotSettingsDialogMount } from "@/components/task-bots/bot-settings-dialog";
import {
  closeBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";

const archiveMutations = vi.hoisted(() => ({
  pending: false,
  resolvePending: null as (() => void) | null,
  calls: [] as Array<{
    readonly epicId: string;
    readonly archived: boolean;
    readonly chats: ReadonlyArray<{
      readonly chatId: string;
      readonly hostId: string;
    }>;
  }>,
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
    mutateAsync: (input: {
      readonly epicId: string;
      readonly archived: boolean;
      readonly chats: ReadonlyArray<{
        readonly chatId: string;
        readonly hostId: string;
      }>;
    }) => {
      archiveMutations.calls.push({
        epicId: input.epicId,
        archived: input.archived,
        chats: input.chats.map(({ chatId, hostId }) => ({ chatId, hostId })),
      });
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

vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-client-for-host-id")
  >()),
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
    EpicConnectionStatusReader: (props: {
      readonly children: (status: {
        readonly text: string;
        readonly sentences: ReadonlyArray<string>;
        readonly severity: "steady";
        readonly announcement: null;
      }) => ReactNode;
    }) =>
      props.children({
        text: "Connected",
        sentences: [],
        severity: "steady",
        announcement: null,
      }),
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

function ReportIssueHandoffProbe(): ReactNode {
  const reportOpen = useDesktopDialogStore(
    (state) => state.activeDialog === "report-issue",
  );
  const closeReport = useDesktopDialogStore((state) => state.close);
  const [successorOpen, setSuccessorOpen] = useState(false);
  return (
    <>
      <Dialog
        open={reportOpen}
        onOpenChange={(open) => {
          if (!open) closeReport();
        }}
      >
        <DialogContent>
          <DialogTitle>Report issue</DialogTitle>
          <Button
            type="button"
            onClick={() => {
              setSuccessorOpen(true);
              closeReport();
            }}
          >
            Continue to details
          </Button>
        </DialogContent>
      </Dialog>
      <Dialog open={successorOpen} onOpenChange={setSuccessorOpen}>
        <DialogContent>
          <DialogTitle>Issue details</DialogTitle>
          <Button type="button" onClick={() => setSuccessorOpen(false)}>
            Finish report
          </Button>
        </DialogContent>
      </Dialog>
    </>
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

function showAgentsTab(): void {
  render(<TaskPanel epicId={EPIC_ID} tabId={tabId} />, { wrapper: Providers });
  act(() => {
    useTaskPanelStore.getState().showView(tabId, "agents");
  });
}

function showBotsTab(): void {
  render(<TaskPanel epicId={EPIC_ID} tabId={tabId} />, { wrapper: Providers });
}

function botRowIds(): string[] {
  return screen
    .queryAllByTestId("task-panel-bot-row")
    .map((row) => row.dataset.chatId ?? "");
}

function restoreButton(row: HTMLElement): HTMLButtonElement {
  return within(row).getByRole<HTMLButtonElement>("button", {
    name: "Restore",
  });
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
  archiveMutations.calls = [];
  archiveMutations.pending = false;
  archiveMutations.resolvePending = null;
  useLeftPanelStore
    .getState()
    .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.Unarchived);
  chatTreeLayout.reset();
  chatTreeLayout.setViewport(10_000);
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
  disposeAllChatSessions();
  coolAllEpics();
  queryClient.clear();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTaskPanelStore.setState(useTaskPanelStore.getInitialState(), true);
  useBotSettingsDialogStore.setState({ target: null });
  useLeftPanelStore
    .getState()
    .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.Unarchived);
  resetNegotiatedManifests();
  __setHostAgentActivityStateForTests(HOST, {}, "local", null);
  useDesktopDialogStore.setState({ reportIssueAvailable: false });
  act(() => {
    useAppLocalNotificationsStore.getState().reset();
    useAppLocalNotificationsStore.getState().deactivateIdentity();
  });
});

describe("the panel's tabs", () => {
  it("lists Agents right after Bots", () => {
    warm(twoBotsOneWithAgents());
    render(<TaskPanel epicId={EPIC_ID} tabId={tabId} />, {
      wrapper: Providers,
    });

    const labels = screen
      .getAllByRole("tab")
      .map((tab) => tab.getAttribute("aria-label"));
    expect(labels.slice(0, 3)).toEqual(["Bots", "Agents", "Artifacts"]);
    expect(TASK_PANEL_TABS.slice(0, 2)).toEqual(["bots", "agents"]);
    expect(screen.getByTestId("task-panel-tab-agents")).not.toBeNull();
  });

  it("shows the Agents body when its tab is pressed, and the Bots body again when Bots is", () => {
    warm(twoBotsOneWithAgents());
    render(<TaskPanel epicId={EPIC_ID} tabId={tabId} />, {
      wrapper: Providers,
    });
    expect(screen.queryByTestId("task-panel-agents")).toBeNull();

    fireEvent.mouseDown(screen.getByTestId("task-panel-tab-agents"), {
      button: 0,
    });

    expect(screen.getByTestId("task-panel-agents")).not.toBeNull();
    expect(screen.queryAllByTestId("task-panel-bot-row")).toHaveLength(0);

    fireEvent.mouseDown(screen.getByTestId("task-panel-tab-bots"), {
      button: 0,
    });

    expect(screen.queryByTestId("task-panel-agents")).toBeNull();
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
    "draws Agents and Threads with different icons in %s",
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

describe("the Agents tab's list", () => {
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

  it("says No agents yet, and what makes them, when the task has none", () => {
    warm([
      chatOf("bot-alpha", { title: "Alpha bot", chatKind: "bot" }),
      chatOf("bot-beta", { title: "Beta bot", chatKind: "bot" }),
    ]);
    showAgentsTab();

    const body = screen.getByTestId("task-panel-agents");
    expect(rowIds()).toEqual([]);
    expect(body.textContent).toBe(
      "No agents yet. Bots start agents when they need help.",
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

  it("mounts a bounded window and draws later agents in order at their depth when scrolled", () => {
    const count = 240;
    const chain: Chats = [
      chatOf("bot-chain", { title: "Chain bot", chatKind: "bot" }),
      ...Array.from({ length: count }, (_, index) =>
        chatOf(`agent-${String(index).padStart(3, "0")}`, {
          title: `Agent ${String(index).padStart(3, "0")}`,
          parentId:
            index === 0
              ? "bot-chain"
              : `agent-${String(index - 1).padStart(3, "0")}`,
          chatKind: "agent",
          createdAt: index + 1,
        }),
      ),
    ];
    warm(chain);
    chatTreeLayout.setViewport(240);
    showAgentsTab();

    const initiallyMounted = rowIds();
    expect(initiallyMounted.length).toBeLessThan(count);
    expect(initiallyMounted.length).toBeGreaterThan(0);
    expect(initiallyMounted[0]).toBe("agent-000");
    expect(initiallyMounted).toEqual(
      [...initiallyMounted].sort((left, right) => left.localeCompare(right)),
    );

    chatTreeLayout.scrollTo(4_320);

    const scrolledRows = rowIds();
    expect(scrolledRows.length).toBeLessThan(count);
    expect(scrolledRows).not.toEqual(initiallyMounted);
    const scrolledAgentId = scrolledRows.find(
      (id) =>
        id.startsWith("agent-") && id !== "agent-000" && id !== "agent-239",
    );
    if (scrolledAgentId === undefined) throw new Error("no scrolled agent row");
    const scrolledDepth = Number(scrolledAgentId.slice("agent-".length));
    expect(scrolledDepth).toBeGreaterThan(0);
    const drawnDepth = Math.min(scrolledDepth, 4);
    expect(marked(scrolledAgentId).dataset.depth).toBe(String(drawnDepth));
    expect(guideCount(marked(scrolledAgentId))).toBe(drawnDepth);
    expect(scrolledRows).toEqual(
      [...scrolledRows].sort((left, right) => left.localeCompare(right)),
    );
  });

  it("updates the offscreen extent witness when canonical agent powers change", async () => {
    warm(
      Array.from({ length: 120 }, (_, index) =>
        chatOf(`agent-${String(index).padStart(3, "0")}`, {
          title: `Agent ${String(index).padStart(3, "0")}`,
          parentId: "bot-alpha",
          chatKind: "agent",
          createdAt: index + 1,
        }),
      ),
    );
    chatTreeLayout.setViewport(240);
    showAgentsTab();

    expect(rowIds()).not.toContain("agent-020");

    setResult({
      setAsideChatIds: [{ ownerUserId: OWNER, chatId: "agent-020" }],
      counts: { labelled: 0, unchecked: 0, setAside: 1, waiting: 0 },
    });

    await waitFor(() => expect(rowIds()).toContain("agent-020"));
    expect(marked("agent-020").dataset.chatPowers).toBe("set-aside");

    setResult({ setAsideChatIds: [] });

    await waitFor(() => expect(rowIds()).not.toContain("agent-020"));
  });

  it("releases the focused row and its neighbor pins when that control becomes set aside", async () => {
    warm(
      Array.from({ length: 120 }, (_, index) =>
        chatOf(`agent-${String(index).padStart(3, "0")}`, {
          title: `Agent ${String(index).padStart(3, "0")}`,
          parentId: "bot-alpha",
          chatKind: "agent",
          createdAt: index + 1,
        }),
      ),
    );
    chatTreeLayout.setViewport(240);
    chatTreeLayout.scrollTo(960);
    showAgentsTab();

    const control = agentRow("agent-020").closest<HTMLElement>("button");
    if (control === null) throw new Error("agent row has no focus control");
    control.focus();
    expect(rowIds()).toEqual(
      expect.arrayContaining(["agent-019", "agent-020", "agent-021"]),
    );

    setResult({
      setAsideChatIds: [
        { ownerUserId: OWNER, chatId: "agent-010" },
        { ownerUserId: OWNER, chatId: "agent-020" },
      ],
      counts: { labelled: 0, unchecked: 0, setAside: 2, waiting: 0 },
    });

    await waitFor(() => expect(document.activeElement).not.toBe(control));
    chatTreeLayout.scrollTo(4_800);

    expect(rowIds()).not.toContain("agent-019");
    expect(rowIds()).not.toContain("agent-020");
    expect(rowIds()).not.toContain("agent-021");
  });

  it("keeps keyboard focus on its agent row while scrolling the virtual window", async () => {
    const count = 80;
    warm([
      chatOf("bot-chain", { title: "Chain bot", chatKind: "bot" }),
      ...Array.from({ length: count }, (_, index) =>
        chatOf(`agent-${String(index).padStart(3, "0")}`, {
          title: `Agent ${String(index).padStart(3, "0")}`,
          parentId:
            index === 0
              ? "bot-chain"
              : `agent-${String(index - 1).padStart(3, "0")}`,
          chatKind: "agent",
          createdAt: index + 1,
        }),
      ),
    ]);
    chatTreeLayout.setViewport(240);
    showAgentsTab();
    const user = userEvent.setup();
    const first = agentRow("agent-000");

    first.focus();
    await user.tab();

    expect(document.activeElement).toBe(agentRow("agent-001"));
    chatTreeLayout.scrollTo(2_880);
    expect(document.activeElement).toBe(agentRow("agent-001"));
    expect(rowIds()).toContain("agent-001");
  });

  it("tabs across the virtual-window boundary and back without skipping an agent", async () => {
    const count = 100;
    warm([
      chatOf("bot-chain", { title: "Chain bot", chatKind: "bot" }),
      ...Array.from({ length: count }, (_, index) =>
        chatOf(`agent-${String(index).padStart(3, "0")}`, {
          title: `Agent ${String(index).padStart(3, "0")}`,
          parentId:
            index === 0
              ? "bot-chain"
              : `agent-${String(index - 1).padStart(3, "0")}`,
          chatKind: "agent",
          createdAt: index + 1,
        }),
      ),
    ]);
    chatTreeLayout.setViewport(240);
    showAgentsTab();
    const user = userEvent.setup();
    // The final mounted row is pinned at the far end of the list. Cross from
    // the last row in the initial virtual window instead.
    const lastInitiallyMountedId = rowIds().at(-2);
    if (lastInitiallyMountedId === undefined)
      throw new Error("no initially mounted agent rows");
    const lastInitiallyMounted = agentRow(lastInitiallyMountedId);
    const lastIndex = Number(lastInitiallyMountedId.slice("agent-".length));
    lastInitiallyMounted.focus();

    await user.tab();

    const nextId = `agent-${String(lastIndex + 1).padStart(3, "0")}`;
    expect(document.activeElement).toBe(agentRow(nextId));
    expect(rowIds()).toContain(nextId);

    await user.tab({ shift: true });

    expect(document.activeElement).toBe(agentRow(lastInitiallyMountedId));
  });

  it("enters at the first or last agent from outside after scrolling", async () => {
    const count = 120;
    warm([
      chatOf("bot-chain", { title: "Chain bot", chatKind: "bot" }),
      ...Array.from({ length: count }, (_, index) =>
        chatOf(`agent-${String(index).padStart(3, "0")}`, {
          title: `Agent ${String(index).padStart(3, "0")}`,
          parentId:
            index === 0
              ? "bot-chain"
              : `agent-${String(index - 1).padStart(3, "0")}`,
          chatKind: "agent",
          createdAt: index + 1,
        }),
      ),
    ]);
    chatTreeLayout.setViewport(240);
    showAgentsTab();
    chatTreeLayout.scrollTo(3_600);
    const region = screen.getByTestId("task-panel-agents");
    const parent = region.parentElement;
    if (parent === null) throw new Error("agents region has no scroll parent");
    const user = userEvent.setup();
    const before = document.createElement("button");
    parent.insertBefore(before, region);
    before.focus();

    await user.tab();

    expect(document.activeElement).toBe(pickerTrigger());
    await user.tab();
    expect(document.activeElement).toBe(
      screen.getByTestId("task-panel-agents-working"),
    );
    await user.tab();
    expect(document.activeElement).toBe(headingOf("Chain bot"));
    await user.tab();
    expect(document.activeElement).toBe(agentRow("agent-000"));
    const after = document.createElement("button");
    parent.insertBefore(after, region.nextSibling);
    after.focus();

    await user.tab({ shift: true });

    expect(document.activeElement).toBe(agentRow("agent-119"));
  });
});

describe("the Bots tab's virtual rows", () => {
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

  it("keeps a pending Restore disabled when its archived row scrolls out and back in", async () => {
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

    fireEvent.click(restore);
    await waitFor(() => expect(restore.disabled).toBe(true));
    chatTreeLayout.scrollTo(0);
    chatTreeLayout.scrollTo(2_000);

    const restoredRow = screen
      .getAllByTestId("task-panel-archived-bot-row")
      .find((row) => row.dataset.chatId === "archived-040");
    if (restoredRow === undefined)
      throw new Error("pending bot row is missing");
    await waitFor(() => expect(restoreButton(restoredRow).disabled).toBe(true));
    fireEvent.mouseDown(screen.getByTestId("task-panel-tab-agents"), {
      button: 0,
    });
    expect(screen.getByTestId("task-panel-agents")).not.toBeNull();
    fireEvent.mouseDown(screen.getByTestId("task-panel-tab-bots"), {
      button: 0,
    });
    chatTreeLayout.scrollTo(2_000);
    const returnedRow = screen
      .getAllByTestId("task-panel-archived-bot-row")
      .find((row) => row.dataset.chatId === "archived-040");
    if (returnedRow === undefined)
      throw new Error("pending bot row is missing after tab switch");
    expect(restoreButton(returnedRow).disabled).toBe(true);
    const complete = archiveMutations.resolvePending;
    if (complete === null) throw new Error("restore mutation is not pending");
    act(() => {
      complete();
    });
    await waitFor(() =>
      expect(restoreButton(returnedRow).disabled).toBe(false),
    );
  });

  it("keeps bot settings focus return working while the settings row is scrolled away", async () => {
    const count = 120;
    warm(
      Array.from({ length: count }, (_, index) =>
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
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("releases the bot row lease when settings close after pane defocus", async () => {
    const count = 120;
    warm(
      Array.from({ length: count }, (_, index) =>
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
    chatTreeLayout.scrollTo(4_800);

    expect(botRowIds()).toContain("bot-020");
    fireEvent.click(screen.getByTestId("pane-focus-toggle"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(
      screen.getByTestId("pane-focus-toggle"),
    );
    expect(botRowIds()).toContain("bot-020");
    fireEvent.click(screen.getByTestId("pane-focus-toggle"));
    await screen.findByRole("dialog");
    expect(botRowIds()).toContain("bot-020");
    fireEvent.click(screen.getByTestId("pane-focus-toggle"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    act(() => {
      closeBotSettings();
    });

    await waitFor(() => expect(botRowIds()).not.toContain("bot-020"));
  });

  it("keeps the archive toggle in More when archived bots are indexed", async () => {
    warm([
      chatOf("archived-menu-bot", {
        title: "Archived menu bot",
        chatKind: "bot",
        archivedAt: 1,
      }),
    ]);
    showBotsTab();
    const user = userEvent.setup();

    await user.click(await screen.findByTestId("task-panel-more"));

    const menuItem = await screen.findByRole("menuitemcheckbox", {
      name: "Show archived bots",
    });
    expect(menuItem.getAttribute("aria-checked")).toBe("false");
    await user.click(menuItem);
    expect(
      useLeftPanelStore.getState().chatArchiveVisibilityByEpicId[EPIC_ID],
    ).toBe(CHAT_ARCHIVE_VISIBILITY.All);
  });

  it("exits past archived rows without Restore without scrolling across the archive", async () => {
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

  it("returns Report issue focus to scrolled-off set-aside bot, thread, and agent rows after dialog handoff", async () => {
    const count = 120;
    warm([
      ...Array.from({ length: count }, (_, index) =>
        chatOf(`bot-${String(index).padStart(3, "0")}`, {
          title: `Bot ${String(index).padStart(3, "0")}`,
          chatKind: "bot",
          createdAt: index + 1,
        }),
      ),
      ...Array.from({ length: count }, (_, index) =>
        chatOf(`thread-${String(index).padStart(3, "0")}`, {
          title: `Thread ${String(index).padStart(3, "0")}`,
          chatKind: "thread",
          threadOf: "bot-000",
          createdAt: count + index + 1,
        }),
      ),
      ...Array.from({ length: count }, (_, index) =>
        chatOf(`agent-${String(index).padStart(3, "0")}`, {
          title: `Agent ${String(index).padStart(3, "0")}`,
          parentId: "bot-000",
          chatKind: "agent",
          createdAt: count * 2 + index + 1,
        }),
      ),
    ]);
    setResult({
      setAsideChatIds: [
        { ownerUserId: OWNER, chatId: "bot-050" },
        { ownerUserId: OWNER, chatId: "thread-050" },
        { ownerUserId: OWNER, chatId: "agent-050" },
      ],
      counts: { labelled: 0, unchecked: 0, setAside: 3, waiting: 0 },
    });
    for (let index = 0; index < count; index += 1) {
      useThreadReadStore
        .getState()
        .setThreadFollowing(`thread-${String(index).padStart(3, "0")}`, true);
    }
    chatTreeLayout.setViewport(240);
    render(
      <>
        <TaskPanel epicId={EPIC_ID} tabId={tabId} />
        <ReportIssueHandoffProbe />
      </>,
      { wrapper: Providers },
    );
    const handoff = async (
      view: "bots" | "threads" | "agents",
      row: HTMLElement,
      nextView: "bots" | "threads" | "agents",
    ): Promise<void> => {
      const report = within(row).getByRole<HTMLButtonElement>("button", {
        name: "Report issue",
      });
      await userEvent.setup().click(report);
      await screen.findByRole("dialog", { name: "Report issue" });
      chatTreeLayout.scrollTo(9_600);
      expect(row.isConnected).toBe(true);

      await userEvent
        .setup()
        .click(screen.getByRole("button", { name: "Continue to details" }));
      await screen.findByRole("dialog", { name: "Issue details" });
      expect(row.isConnected).toBe(true);

      await userEvent
        .setup()
        .click(screen.getByRole("button", { name: "Finish report" }));
      await waitFor(() => expect(document.activeElement).toBe(report));
      expect(row.isConnected).toBe(true);
      screen.getByTestId(`task-panel-tab-${view}`).focus();
      act(() => {
        useTaskPanelStore.getState().showView(tabId, nextView);
      });
    };

    act(() => {
      useTaskPanelStore.getState().showView(tabId, "bots");
    });
    chatTreeLayout.scrollTo(6_200);
    const botRow = screen
      .getAllByTestId("task-panel-bot-row")
      .find((row) => row.dataset.chatId === "bot-050");
    if (botRow === undefined) throw new Error("set-aside bot row is missing");
    await handoff("bots", botRow, "bots");

    chatTreeLayout.scrollTo(0);
    expect(
      screen
        .getAllByTestId("task-panel-bot-row")
        .some((row) => row.dataset.chatId === "bot-000"),
    ).toBe(true);
    chatTreeLayout.scrollTo(1_400);
    const botsRegion = screen.getByTestId("task-panel-bots");
    const threadRow = within(botsRegion)
      .getAllByTestId("task-panel-thread-row")
      .find((row) => row.textContent.includes("Thread 050"));
    if (threadRow === undefined)
      throw new Error("followed thread under its bot is missing");
    const threadShell = threadRow.closest<HTMLElement>("[data-row-key]");
    if (threadShell === null)
      throw new Error("the followed thread has no virtual row");
    expect(threadShell.dataset.rowKey).toBe("thread:thread-050");
    await handoff("bots", threadRow, "agents");

    chatTreeLayout.scrollTo(2_400);
    const agent = agentRow("agent-050");
    await handoff("agents", agent, "bots");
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

  it("lists the person's bots' groups first, then a teammate's bot's, then one last group Agents, each with its count", () => {
    warmWithOutsideAgents();
    setCloudRows([THEIR_AGENT, THEIR_BOT, MY_CLOUD_AGENT, LOOSE_AGENT]);
    showAgentsTab();

    expect(groupHeadings()).toEqual([
      ["Alpha bot", "2"],
      ["Title of their-bot", "1"],
      ["Agents", "2"],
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

    expect(
      Array.from(
        screen
          .getByTestId("task-panel-agents")
          .querySelectorAll("[data-chat-id]"),
      ).map((row) => row.getAttribute("data-chat-id")),
    ).toEqual(["agent-one", "agent-of-gone", "loose-agent"]);

    cleanup();
    coolAllEpics();
    warm(twoBotsOneWithAgents());
    setCloudRows([]);
    showAgentsTab();
    expect(groupHeadings().map(([label]) => label)).not.toContain("Agents");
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
      ["Agents", "1"],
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

// TaskPanel is the phone drawer's panel, so the reveal that reaches it is the
// phone's: it shows the Agents view. The desktop column's routing is pinned in
// `task-panel-reveal-agent.test.ts`.
describe("Reveal in sidebar on an agent's tile", () => {
  beforeEach(() => {
    viewport.mobile = true;
  });

  afterEach(() => {
    viewport.mobile = false;
  });

  it("shows the Agents tab and has the row of that agent served, which carries its chat id as its node id", () => {
    warm(twoBotsOneWithAgents());
    showAgentsTab();
    act(() => {
      useTaskPanelStore.getState().showView(tabId, "bots");
    });
    expect(screen.queryByTestId("task-panel-agents")).toBeNull();
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("not warm");

    act(() => {
      revealChatInTaskPanel(handle, tabId, "agent-two");
    });

    expect(screen.getByTestId("task-panel-agents")).not.toBeNull();
    expect(
      screen
        .getByTestId("task-panel-agents")
        .querySelector('[data-sidebar-node-id="agent-two"]'),
    ).not.toBeNull();
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[tabId],
    ).toBeUndefined();
  });

  it("scrolls an off-screen agent into the virtual window and serves its reveal request", () => {
    const count = 120;
    warm([
      chatOf("bot-chain", { title: "Chain bot", chatKind: "bot" }),
      ...Array.from({ length: count }, (_, index) =>
        chatOf(`agent-${String(index).padStart(3, "0")}`, {
          title: `Agent ${String(index).padStart(3, "0")}`,
          parentId:
            index === 0
              ? "bot-chain"
              : `agent-${String(index - 1).padStart(3, "0")}`,
          chatKind: "agent",
          createdAt: index + 1,
        }),
      ),
    ]);
    chatTreeLayout.setViewport(240);
    showAgentsTab();
    expect(rowIds()).not.toContain("agent-060");
    act(() => {
      useTaskPanelStore.getState().showView(tabId, "bots");
    });
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("not warm");

    act(() => {
      revealChatInTaskPanel(handle, tabId, "agent-060");
    });

    expect(screen.getByTestId("task-panel-agents")).not.toBeNull();
    expect(
      agentRow("agent-060").closest("[data-sidebar-node-id]"),
    ).not.toBeNull();
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[tabId],
    ).toBeUndefined();
  });

  it("does not scroll for an off-screen set-aside agent that has no sidebar reveal target", () => {
    const count = 120;
    warm([
      chatOf("bot-chain", { title: "Chain bot", chatKind: "bot" }),
      ...Array.from({ length: count }, (_, index) =>
        chatOf(`agent-${String(index).padStart(3, "0")}`, {
          title: `Agent ${String(index).padStart(3, "0")}`,
          parentId:
            index === 0
              ? "bot-chain"
              : `agent-${String(index - 1).padStart(3, "0")}`,
          chatKind: "agent",
          createdAt: index + 1,
        }),
      ),
    ]);
    setResult({
      setAsideChatIds: [
        { ownerUserId: OWNER, chatId: "agent-060" },
        { ownerUserId: OWNER, chatId: "agent-080" },
      ],
      counts: { labelled: 0, unchecked: 0, setAside: 2, waiting: 0 },
    });
    chatTreeLayout.setViewport(240);
    showAgentsTab();
    act(() => {
      useTaskPanelStore.getState().showView(tabId, "bots");
    });
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("not warm");

    act(() => {
      revealChatInTaskPanel(handle, tabId, "agent-060");
    });

    expect(
      chatTreeLayout.scrollRequests().filter((offset) => offset > 0),
    ).toEqual([]);
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[tabId],
    ).not.toBeUndefined();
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

describe("narrowing the Agents tab", () => {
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

  it("says No agents are working when none works, with the filter still there to turn it off", () => {
    warm(twoBotsOneWithAgents());
    showAgentsTab();

    pressWorking();

    const body = screen.getByTestId("task-panel-agents");
    expect(rowIds()).toEqual([]);
    expect(within(body).getByText("No agents are working.")).not.toBeNull();
    expect(screen.queryAllByTestId("task-panel-agents-group-heading")).toEqual(
      [],
    );
    pressWorking();
    expect(rowIds()).toHaveLength(3);
    expect(within(body).queryByText("No agents are working.")).toBeNull();
  });

  it("folds a group on a press of its heading and unfolds it on the next, keeping the count", () => {
    warmTwoBotsWithAWorkingAgent();
    showAgentsTab();
    const heading = headingOf("Alpha bot");
    expect(heading.getAttribute("aria-expanded")).toBe("true");
    const controlledId = heading.getAttribute("aria-controls");
    if (controlledId === null)
      throw new Error("open group has no controlled rows");
    const controlled = document.getElementById(controlledId);
    if (controlled === null) throw new Error("controlled rows are missing");
    expect(controlled.contains(agentRow("agent-one"))).toBe(true);
    const workingId = screen
      .getByTestId("task-panel-agents-working")
      .getAttribute("aria-controls");
    if (workingId === null)
      throw new Error("Working has no controlled results");
    const results = document.getElementById(workingId);
    if (results === null) throw new Error("controlled results are missing");
    expect(results.contains(heading)).toBe(true);
    expect(
      results.contains(screen.getByTestId("task-panel-agents-working")),
    ).toBe(false);

    fireEvent.click(heading);

    expect(headingOf("Alpha bot").getAttribute("aria-expanded")).toBe("false");
    expect(headingOf("Alpha bot").getAttribute("aria-controls")).toBeNull();
    expect(document.getElementById(controlledId)).toBeNull();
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
