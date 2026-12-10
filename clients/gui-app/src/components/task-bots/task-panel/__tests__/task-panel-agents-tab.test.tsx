/**
 * The task panel's Agents tab, in the real panel over a real open-epic
 * session: the tab sits right after Bots, lists each bot's agents under the
 * bot's heading with their count, says each agent's state as a bot's row says
 * it, marks a read-only or set-aside agent as the Bots tab does, offers no way
 * to make an agent, and opens an agent's chat on a press.
 */
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type {
  HostNotificationsIndicatorState,
  HostNotificationsIndicatorStateResponse,
} from "@traycer/protocol/host/notifications/contracts";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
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
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import { TASK_PANEL_TABS } from "@/stores/task-bots/task-panel-store";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import { TaskPanel } from "../task-panel";

/** Each host's answer to the indicator query, by host id. */
const answers = vi.hoisted(() => ({
  byHost: new Map<string, HostNotificationsIndicatorStateResponse>(),
}));

/** What a press on an agent row opened. */
const opened = vi.hoisted(() => ({ calls: [] as unknown[] }));

vi.mock("@/lib/commands/actions/open-into-target", () => ({
  openTileIntoTargetGroup: (input: unknown) => {
    opened.calls.push(input);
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

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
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
          {props.children}
        </EpicSessionContext.Provider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

function showAgentsTab(): void {
  render(<TaskPanel epicId={EPIC_ID} tabId={tabId} />, { wrapper: Providers });
  act(() => {
    useTaskPanelStore.getState().showView(tabId, "agents");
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
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  answers.byHost.clear();
  opened.calls = [];
});

afterEach(() => {
  cleanup();
  disposeAllChatSessions();
  coolAllEpics();
  queryClient.clear();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTaskPanelStore.setState(useTaskPanelStore.getInitialState(), true);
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

describe("the Agents tab's list", () => {
  it("shows each bot's agents under the bot's heading with their count, indented by depth, and skips a bot with none", () => {
    warm(twoBotsOneWithAgents());
    showAgentsTab();

    const body = screen.getByTestId("task-panel-agents");
    expect(within(body).getByText("Alpha bot")).not.toBeNull();
    expect(within(body).getByText("3")).not.toBeNull();
    expect(within(body).queryByText("Beta bot")).toBeNull();
    expect(rowIds()).toEqual(["agent-one", "agent-one-child", "agent-two"]);
    expect(marked("agent-one").style.paddingInlineStart).toBe("0px");
    expect(marked("agent-one-child").style.paddingInlineStart).toBe("12px");
    expect(marked("agent-two").style.paddingInlineStart).toBe("0px");
  });

  it("shows no row and no text when the task has no agents", () => {
    warm([
      chatOf("bot-alpha", { title: "Alpha bot", chatKind: "bot" }),
      chatOf("bot-beta", { title: "Beta bot", chatKind: "bot" }),
    ]);
    showAgentsTab();

    const body = screen.getByTestId("task-panel-agents");
    expect(rowIds()).toEqual([]);
    expect(body.textContent).toBe("");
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
    expect(row.dataset.chatPowers).toBe("set-aside");
    expect(row.tagName.toLowerCase()).not.toBe("button");
    expect(within(row).getByText("Couldn't be updated")).not.toBeNull();
    expect(within(row).getByRole("button")).not.toBeNull();
    opened.calls = [];
    fireEvent.click(within(row).getByText("kindless-agent"));
    expect(opened.calls).toEqual([]);
  });
});

describe("pressing an agent's row", () => {
  it("opens the agent's chat into the canvas's active pane, focusing a tab already open for it", () => {
    warm(twoBotsOneWithAgents());
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvas === undefined) throw new Error("no canvas");
    showAgentsTab();

    fireEvent.click(agentRow("agent-two"));

    expect(opened.calls).toHaveLength(1);
    expect(opened.calls[0]).toMatchObject({
      tabId,
      groupId: canvas.activePaneId ?? firstPaneIdOf(canvas),
      dedupe: true,
      ref: {
        id: "agent-two",
        type: "chat",
        name: "Agent two",
        hostId: HOST,
      },
    });
  });
});

function firstPaneIdOf(canvas: { readonly root: unknown }): string | null {
  const root = canvas.root;
  if (typeof root !== "object" || root === null) return null;
  const id: unknown = Reflect.get(root, "id");
  return typeof id === "string" ? id : null;
}
