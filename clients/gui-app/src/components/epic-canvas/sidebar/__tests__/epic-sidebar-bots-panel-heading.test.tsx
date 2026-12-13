import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { EpicLeftPanelHost } from "@/components/epic-canvas/sidebar/epic-sidebar";
import { TaskPanelBotsTab } from "@/components/task-bots/task-panel/task-panel-bots-tab";
import { TaskPanelSkillsTab } from "@/components/task-bots/task-panel/task-panel-skills-tab";
import { TaskRailScope } from "@/components/task-bots/task-panel/task-rail-scope";
import { useOpenTaskBots } from "@/components/task-bots/task-panel/use-task-bots";
import { SidebarProvider } from "@/components/ui/sidebar";
import { teammateTaskBots } from "@/components/task-bots/task-panel/teammate-task-chats";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { applyRail, currentLayoutArrangement } from "@/lib/layout/rail-view";
import { stackRailPanels } from "@/lib/layout/layout-arrangement";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { useEpicSidebarExpansionStore } from "@/stores/epics/epic-sidebar-expansion-store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import {
  panelHeaderSearchSurfaceKey,
  usePanelHeaderSearchStore,
} from "@/stores/epics/panel-header-search-store";
import { chatTreeLayout } from "@/__tests__/chat-tree-virtual-layout";
import { projectTreeSlice } from "@/stores/epics/open-epic/projection-helpers";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type {
  ArtifactProjection,
  ChatProjection,
} from "@/stores/epics/open-epic/types";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";

// jsdom has no layout, so the worker rows are drawn by the stand-in virtualizer.
vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (await import("@/__tests__/chat-tree-virtual-layout")).mockReactVirtual(
    importOriginal,
  ),
);

// The worker rows ask for the task's hosts, reachability and cloud list; the
// shared mocks answer for one reachable computer.
vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) =>
  (await import("./chat-tree-host-mocks")).hostClientForHostIdMock(
    importOriginal,
  ),
);
vi.mock(
  "@/hooks/epic/use-task-hosts-view",
  async () => (await import("./chat-tree-host-mocks")).taskHostsViewMock,
);
vi.mock(
  "@/hooks/pr/use-owner-pr-references",
  async () => (await import("./chat-tree-host-mocks")).ownerPrReferencesMock,
);
vi.mock(
  "@/hooks/notifications/use-fleet-notification-indicators",
  async (importOriginal) =>
    (await import("./chat-tree-host-mocks")).notificationIndicatorsMock(
      importOriginal,
    ),
);
vi.mock("@/hooks/agent/use-host-reachability", async (importOriginal) =>
  (await import("./chat-tree-host-mocks")).hostReachabilityMock(importOriginal),
);
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) =>
  (await import("./chat-tree-host-mocks")).cloudChatQueriesMock(importOriginal),
);

// Starting a bot goes through the app's task list and the host; its own
// suites (`start-thread.test.ts`) hold that. Here the add button's claim is
// that it asks for a bot in this task.
const startNewBot = vi.hoisted(() => vi.fn<(taskId: string) => void>());
vi.mock(
  "@/components/task-bots/new-conversation-actions",
  async (original) => ({
    ...(await original<
      typeof import("@/components/task-bots/new-conversation-actions")
    >()),
    startNewBot,
  }),
);

// Opening a bot with a draft reaches the canvas and a chat session; the
// Skills add button's claim is which bot it asks.
const openBotWithDraft = vi.hoisted(() => vi.fn());
vi.mock(
  "@/components/task-bots/task-panel/task-panel-open",
  async (original) => ({
    ...(await original<
      typeof import("@/components/task-bots/task-panel/task-panel-open")
    >()),
    openBotWithDraft,
  }),
);

// "Agent office" opens its tile through the task's navigation, which the
// router owns; the menu's claim is the tile it asks for.
const tileNavigation = vi.hoisted(() => ({
  openTile: vi.fn<(intent: unknown, origin: unknown) => void>(),
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => tileNavigation,
}));

// The Simulators panel's availability reads the computer's status, which the
// column's other panels do not need for these lists.
vi.mock(
  "@/components/epic-canvas/sidebar/use-simulator-panel-availability",
  () => ({
    useSimulatorPanelAvailability: () => ({
      localHostRunsSimulators: false,
      hasSimulatorRecords: false,
    }),
  }),
);

// The footer line names the task in the task list, which needs a host
// runtime; the lists' headings do not.
vi.mock("@/components/task-bots/task-panel/task-panel-footer-text", () => ({
  useTaskPanelFooterText: () => null,
}));

// The column asks the task's cloud list for teammates' bots; the case that
// needs one hands them over here, and every other case has none.
const teammateRows = vi.hoisted(() => ({
  value: [] as ReadonlyArray<CloudChatSummaryV13>,
}));
vi.mock(
  "@/components/task-bots/task-panel/use-teammate-task-bots",
  async (original) => {
    const actual =
      await original<
        typeof import("@/components/task-bots/task-panel/use-teammate-task-bots")
      >();
    return {
      ...actual,
      useTeammateTaskBots: () =>
        teammateTaskBots(teammateRows.value, {
          statesKinds: true,
          artifactIds: [],
        }),
    };
  },
);
vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => "Dana",
}));

const EPIC_ID = "bots-heading-epic";
const HOST_ID = "bots-heading-host";
const OWNER_ID = "bots-heading-owner";

const TEAMMATE_BOT: CloudChatSummaryV13 = {
  identity: {
    taskId: EPIC_ID,
    chatId: "their-bot",
    ownerUserId: "dana-user",
  },
  ownerHostId: "dana-host",
  createdAt: 100,
  visibility: "task",
  title: "Dana's helper",
  isTitleEditedByUser: false,
  parentChatId: null,
  isArchived: false,
  runSettingsSummary: null,
  metadataUpdatedAt: 200,
  headSha256: null,
  publishedAt: null,
  throughRecordSeq: null,
  isOwnedByViewer: false,
  chatKind: "bot",
};

let queryClient: QueryClient;
let tabId = "";
let handle: OpenEpicStoreHandle;

function bot(id: string, title: string) {
  return chatProjection(id, {
    title,
    userId: OWNER_ID,
    hostId: HOST_ID,
    chatKind: "bot",
  });
}

function skill(name: string): ArtifactProjection {
  return {
    id: `skill-${name}`,
    kind: "spec",
    title: "SKILL.md",
    layout: "file",
    folderName: name,
    parentId: null,
    artifactRoomId: `skill-${name}-room`,
    createdAt: 1,
    updatedAt: 1,
    status: null,
    createdManually: false,
    relativePath: `skills/${name}/SKILL.md`,
  };
}

function putBots(bots: ReadonlyArray<ChatProjection>): void {
  act(() => {
    handle.store.setState({
      chats: {
        allIds: bots.map((chat) => chat.id),
        byId: Object.fromEntries(bots.map((chat) => [chat.id, chat])),
      },
    });
  });
}

function putSkills(names: ReadonlyArray<string>): void {
  const skills = names.map(skill);
  act(() => {
    handle.store.setState({
      artifacts: {
        allIds: skills.map((entry) => entry.id),
        byId: Object.fromEntries(skills.map((entry) => [entry.id, entry])),
      },
    });
  });
}

function Providers(props: { readonly children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <EpicSessionContext.Provider value={handle}>
          <EpicViewTabContext.Provider value={tabId}>
            <TabHostContext.Provider value={HOST_ID}>
              {props.children}
            </TabHostContext.Provider>
          </EpicViewTabContext.Provider>
        </EpicSessionContext.Provider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

function mountColumn(panelId: "bots" | "skills"): void {
  useLayoutStore.getState().setRegionValues("railArtifacts", {
    shown: "hidden",
  });
  useLeftPanelStore.setState({
    activePanelIdByTabId: { [tabId]: panelId },
    mainCollapsedByTabId: { [tabId]: false },
  });
  render(
    <SidebarProvider>
      <TaskRailScope epicId={EPIC_ID} tabId={tabId}>
        <EpicLeftPanelHost epicId={EPIC_ID} tabId={tabId} />
      </TaskRailScope>
    </SidebarProvider>,
    { wrapper: Providers },
  );
}

/** The desktop column's open panel, with the others of its stack off. */
function renderColumnPanel(panelId: "bots" | "skills"): HTMLElement {
  mountColumn(panelId);
  return screen.getByTestId(`epic-left-panel-section-${panelId}`);
}

/** Bots and Skills as one stack, so each section can fold. */
function renderBotsSkillsStack(): void {
  act(() => {
    applyRail(
      stackRailPanels(currentLayoutArrangement(), "skills", "bots", "stack")
        .rail,
    );
  });
  mountColumn("bots");
}

/** The section's title with whatever the header draws right after it. */
function headerTitleRow(section: HTMLElement, title: string): string {
  return (
    within(section).getByText(title, { exact: true }).parentElement
      ?.textContent ?? ""
  );
}

beforeEach(() => {
  chatTreeLayout.reset();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  warmEpic(EPIC_ID, [bot("bot-1", "Release helper")]);
  const warm = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (warm === null) throw new Error(`${EPIC_ID} is not warm`);
  handle = warm;
  handleHostIds.set(handle, HOST_ID);
  handle.store.setState({ snapshotLoaded: true });
  tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT, overrides: {} });
  startNewBot.mockReset();
  tileNavigation.openTile.mockReset();
  teammateRows.value = [];
  openBotWithDraft.mockReset();
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  queryClient.clear();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useNewConversationModalOpenStore.getState().close();
  usePanelHeaderSearchStore.setState(
    usePanelHeaderSearchStore.getInitialState(),
    true,
  );
  useEpicSidebarExpansionStore.setState({
    userExpandedByScope: {},
    userCollapsedByScope: {},
  });
});

describe("the task column's Bots panel", () => {
  it("names the list once: the header holds the count and the add button, and the body draws no heading", () => {
    const section = renderColumnPanel("bots");

    expect(headerTitleRow(section, "Bots")).toBe("Bots1");
    expect(within(section).getAllByText("Bots", { exact: true })).toHaveLength(
      1,
    );
    expect(
      within(section).getAllByRole("button", { name: "Add a bot" }),
    ).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Add a bot" })).toHaveLength(
      1,
    );
    expect(within(section).getByText("Release helper")).toBeTruthy();
  });

  it("counts a teammate's bot with the task's own, and lists its row in the section", () => {
    teammateRows.value = [TEAMMATE_BOT];
    const section = renderColumnPanel("bots");

    expect(headerTitleRow(section, "Bots")).toBe("Bots2");
    expect(within(section).getAllByText("Bots", { exact: true })).toHaveLength(
      1,
    );
    const theirs = within(section).getByTestId("task-panel-teammate-bot-row");
    expect(within(theirs).getByText("Dana's helper")).toBeTruthy();
    expect(
      within(section)
        .getByText("Bots", { exact: true })
        .compareDocumentPosition(theirs) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("draws no count and no add button while search results stand in for the list, and both return when the search is cleared", async () => {
    const user = userEvent.setup();
    putBots([bot("bot-1", "Release helper"), bot("bot-2", "Second helper")]);
    const section = renderColumnPanel("bots");
    const field = screen.getByPlaceholderText("Search bots and messages…");

    await user.type(field, "Release");
    expect(await within(section).findByText("Results")).toBeTruthy();
    expect(headerTitleRow(section, "Bots")).toBe("Bots");
    expect(screen.queryByRole("button", { name: "Add a bot" })).toBeNull();

    await user.clear(field);
    await user.type(field, "zzz-no-such-bot");
    expect(
      await within(section).findByTestId("task-panel-bots-search-empty"),
    ).toBeTruthy();
    expect(headerTitleRow(section, "Bots")).toBe("Bots");
    expect(screen.queryByRole("button", { name: "Add a bot" })).toBeNull();

    await user.clear(field);
    expect(headerTitleRow(section, "Bots")).toBe("Bots2");
    expect(screen.getAllByRole("button", { name: "Add a bot" })).toHaveLength(
      1,
    );
  });

  it("follows the task's bots", () => {
    const section = renderColumnPanel("bots");

    putBots([bot("bot-1", "Release helper"), bot("bot-2", "Second helper")]);

    expect(headerTitleRow(section, "Bots")).toBe("Bots2");
  });

  it("asks for a bot in this task when the header's add button is pressed", () => {
    renderColumnPanel("bots");

    fireEvent.click(screen.getByRole("button", { name: "Add a bot" }));

    expect(startNewBot).toHaveBeenCalledExactlyOnceWith(EPIC_ID);
  });

  it("draws no count until the task's records have loaded, even for a teammate's bot already listed", () => {
    teammateRows.value = [TEAMMATE_BOT];
    putBots([]);
    handle.store.setState({ snapshotLoaded: false });
    const section = renderColumnPanel("bots");
    expect(headerTitleRow(section, "Bots")).toBe("Bots");

    putBots([bot("bot-1", "Release helper")]);
    act(() => {
      handle.store.setState({ snapshotLoaded: true });
    });

    expect(headerTitleRow(section, "Bots")).toBe("Bots2");
  });
});

describe("the task column's Bots panel selection", () => {
  function worker(id: string) {
    return chatProjection(id, {
      title: `Worker ${id}`,
      userId: OWNER_ID,
      hostId: HOST_ID,
      chatKind: "agent",
      parentId: "bot-1",
    });
  }

  beforeEach(() => {
    putBots([bot("bot-1", "Release helper"), worker("w1"), worker("w2")]);
    act(() => {
      const { chats, artifacts } = handle.store.getState();
      handle.store.setState({
        permissionRole: "editor",
        tree: projectTreeSlice(artifacts, chats),
      });
    });
    useLeftPanelStore
      .getState()
      .setBotsWorkersView(EPIC_ID, { showWorkers: true, workingOnly: false });
  });

  it("swaps the filter for the selection actions while Select workers is on, and Cancel brings the filter back", async () => {
    const user = userEvent.setup();
    const section = renderColumnPanel("bots");

    await user.click(within(section).getByTestId("epic-sidebar-more-chats"));
    await user.click(
      await screen.findByTestId("task-panel-bots-select-workers"),
    );

    expect(
      within(section).getByTestId("epic-sidebar-artifact-selection-count")
        .textContent,
    ).toBe("0 selected");
    expect(within(section).queryByTestId("task-panel-bots-filter")).toBeNull();
    expect(within(section).queryByTestId("epic-sidebar-more-chats")).toBeNull();

    await user.click(
      within(section).getByRole("button", { name: "Cancel selection" }),
    );

    expect(within(section).getByTestId("task-panel-bots-filter")).toBeTruthy();
    expect(within(section).queryByTestId("epic-sidebar-select-w1")).toBeNull();
  });

  it("selects every worker drawn with Select all, none of the bots, and names them workers on Delete", async () => {
    const user = userEvent.setup();
    const section = renderColumnPanel("bots");
    await user.click(within(section).getByTestId("epic-sidebar-more-chats"));
    await user.click(
      await screen.findByTestId("task-panel-bots-select-workers"),
    );

    expect(
      within(section).queryByTestId("epic-sidebar-select-bot-1"),
    ).toBeNull();
    await user.click(
      within(section).getByRole("button", { name: "Select all" }),
    );

    expect(
      within(section).getByTestId("epic-sidebar-artifact-selection-count")
        .textContent,
    ).toBe("2 selected");
    expect(
      within(section).getByRole("checkbox", { name: "Select Worker w1" }),
    ).toHaveProperty("checked", true);
    expect(
      within(section).getByRole("button", {
        name: "Delete 2 selected workers",
      }),
    ).toBeTruthy();
  });
});

describe("the task column's Bots panel bulk delete", () => {
  it("refuses a selected row that is a bot with another bot under it, naming it, and keeps the dialog's Delete off", async () => {
    // An untitled archived bot is a row of the tree, and a bot of the task.
    putBots([
      bot("bot-1", "Release helper"),
      {
        ...chatProjection("old-bot", {
          title: "",
          userId: OWNER_ID,
          hostId: HOST_ID,
          chatKind: "bot",
          archivedAt: 5,
        }),
      },
      chatProjection("bot-2", {
        title: "Inner helper",
        userId: OWNER_ID,
        hostId: HOST_ID,
        chatKind: "bot",
        parentId: "old-bot",
      }),
    ]);
    act(() => {
      const { chats, artifacts } = handle.store.getState();
      handle.store.setState({
        permissionRole: "editor",
        tree: projectTreeSlice(artifacts, chats),
      });
    });
    useLeftPanelStore
      .getState()
      .setBotsWorkersView(EPIC_ID, { showWorkers: true, workingOnly: false });
    useLeftPanelStore.getState().setChatArchiveVisibility(EPIC_ID, "all");
    const user = userEvent.setup();
    const section = renderColumnPanel("bots");
    await user.click(within(section).getByTestId("epic-sidebar-more-chats"));
    await user.click(
      await screen.findByTestId("task-panel-bots-select-workers"),
    );
    await user.click(
      within(section).getByTestId("epic-sidebar-select-old-bot"),
    );

    await user.click(
      within(section).getByRole("button", { name: "Delete 1 selected worker" }),
    );

    const dialog = await screen.findByTestId("confirm-destructive-dialog");
    expect(dialog.textContent).toMatch(/has another bot under it\./);
    expect(
      within(dialog)
        .getByRole("button", { name: "Delete" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });
});

describe("the task column's Bots panel ⋯ menu", () => {
  function worker(id: string, parentId: string) {
    return chatProjection(id, {
      title: `Worker ${id}`,
      userId: OWNER_ID,
      hostId: HOST_ID,
      chatKind: "agent",
      parentId,
    });
  }

  function putWorkers(showWorkers: boolean): void {
    putBots([
      bot("bot-1", "Release helper"),
      worker("w1", "bot-1"),
      worker("w1x", "w1"),
    ]);
    act(() => {
      const { chats, artifacts } = handle.store.getState();
      handle.store.setState({
        permissionRole: "editor",
        tree: projectTreeSlice(artifacts, chats),
      });
    });
    useLeftPanelStore
      .getState()
      .setBotsWorkersView(EPIC_ID, { showWorkers, workingOnly: false });
  }

  async function openMenu(section: HTMLElement) {
    const user = userEvent.setup();
    await user.click(within(section).getByTestId("epic-sidebar-more-chats"));
    return user;
  }

  it("sits beside the filter in the header, and lists its five items", async () => {
    putWorkers(true);
    const section = renderColumnPanel("bots");
    const more = within(section).getByRole("button", {
      name: "More worker actions",
    });
    expect(more.parentElement).toBe(
      within(section).getByTestId("task-panel-bots-filter").parentElement,
    );

    await openMenu(section);

    expect(
      within(await screen.findByRole("menu"))
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual([
      "Search workers",
      "Add agent",
      "Agent office",
      "Collapse all",
      "Select workers",
    ]);
  });

  it("asks the Bots search for a search from Search workers, and the panel takes the request", async () => {
    putWorkers(true);
    const section = renderColumnPanel("bots");
    const user = await openMenu(section);
    const key = panelHeaderSearchSurfaceKey(tabId, "bots");
    const asked: boolean[] = [];
    const unsubscribe = usePanelHeaderSearchStore.subscribe((state) => {
      asked.push(state.openBySurfaceKey[key] === true);
    });

    await user.click(await screen.findByText("Search workers"));
    unsubscribe();

    // The focus the box then takes is a browser's to hold: the
    // bots-panel-workers browser spec checks it.
    expect(asked).toContain(true);
    expect(
      usePanelHeaderSearchStore.getState().openBySurfaceKey[key],
    ).toBeUndefined();
  });

  it("opens the New Conversation dialog under no bot from Add agent on the desktop", async () => {
    putWorkers(true);
    const section = renderColumnPanel("bots");
    const user = await openMenu(section);

    await user.click(await screen.findByTestId("epic-sidebar-add-chat-root"));

    expect(useNewConversationModalOpenStore.getState().request).toEqual({
      epicId: EPIC_ID,
      tabId,
      placement: null,
      parentId: null,
      hostId: null,
    });
  });

  it("opens the agent office tile from Agent office", async () => {
    putWorkers(true);
    const section = renderColumnPanel("bots");
    const user = await openMenu(section);

    await user.click(
      await screen.findByTestId("epic-sidebar-more-open-comm-graph"),
    );

    expect(tileNavigation.openTile).toHaveBeenCalledOnce();
    const [intent, origin] = tileNavigation.openTile.mock.calls[0];
    expect(intent).toMatchObject({
      node: { type: "comm-graph" },
      target: { epicId: EPIC_ID },
    });
    expect(origin).toBe("user");
  });

  it("folds every bot and every worker under one from Collapse all", async () => {
    putWorkers(true);
    const section = renderColumnPanel("bots");
    expect(within(section).getByTestId("epic-sidebar-item-w1x")).toBeTruthy();
    const user = await openMenu(section);

    await user.click(await screen.findByText("Collapse all"));

    expect(within(section).queryByTestId("epic-sidebar-item-w1")).toBeNull();
    expect(within(section).queryByTestId("epic-sidebar-item-w1x")).toBeNull();
    expect(within(section).getByText("Release helper")).toBeTruthy();
  });

  it("disables Select workers while no worker can be selected, and while the task is disconnected", async () => {
    putWorkers(false);
    const section = renderColumnPanel("bots");
    const user = await openMenu(section);
    expect(
      (
        await screen.findByTestId("task-panel-bots-select-workers")
      ).getAttribute("aria-disabled"),
    ).toBe("true");
    await user.keyboard("{Escape}");

    useLeftPanelStore
      .getState()
      .setBotsWorkersView(EPIC_ID, { showWorkers: true, workingOnly: false });
    await openMenu(section);
    expect(
      (
        await screen.findByTestId("task-panel-bots-select-workers")
      ).getAttribute("aria-disabled"),
    ).toBeNull();
    await user.keyboard("{Escape}");

    act(() => {
      handle.store.setState({ connectionStatus: "closed" });
    });
    await openMenu(section);
    expect(
      (
        await screen.findByTestId("task-panel-bots-select-workers")
      ).getAttribute("aria-disabled"),
    ).toBe("true");
    expect(
      screen
        .getByTestId("epic-sidebar-add-chat-root")
        .getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it("leaves Add agent and Select workers out for a person who cannot edit the task", async () => {
    putWorkers(true);
    act(() => {
      handle.store.setState({ permissionRole: null });
    });
    const section = renderColumnPanel("bots");

    await openMenu(section);

    expect(
      within(await screen.findByRole("menu"))
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["Search workers", "Agent office", "Collapse all"]);
  });
});

describe("the task column's Skills panel", () => {
  it("names the list once: the header holds the count and the ask button, and the body draws no heading", () => {
    putSkills(["greeter", "reviewer"]);
    const section = renderColumnPanel("skills");

    expect(headerTitleRow(section, "Skills")).toBe("Skills2");
    expect(
      within(section).getAllByText("Skills", { exact: true }),
    ).toHaveLength(1);
    expect(
      screen.getAllByRole("button", { name: "Ask a bot to add a skill" }),
    ).toHaveLength(1);
  });

  it("asks the task's bot to add a skill, and has no ask button while the task has no bot", () => {
    renderColumnPanel("skills");

    fireEvent.click(
      screen.getByRole("button", { name: "Ask a bot to add a skill" }),
    );
    expect(openBotWithDraft).toHaveBeenCalledOnce();
    expect(openBotWithDraft.mock.calls[0][1]).toMatchObject({ id: "bot-1" });

    putBots([]);

    expect(
      screen.queryByRole("button", { name: "Ask a bot to add a skill" }),
    ).toBeNull();
  });
});

describe("a folded section in the task column", () => {
  // Folding reparents the section, so each check reads the live page.
  const askToAddSkill = { name: "Ask a bot to add a skill" };

  it("keeps its count and drops its add button from the tab order until it is expanded", () => {
    putSkills(["greeter"]);
    renderBotsSkillsStack();

    fireEvent.click(screen.getByRole("button", { name: "Collapse Bots" }));
    expect(
      screen.getByRole("button", { name: "Bots 1", expanded: false }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add a bot" })).toBeNull();
    expect(screen.getAllByRole("button", askToAddSkill)).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Expand Bots" }));
    expect(screen.getAllByRole("button", { name: "Add a bot" })).toHaveLength(
      1,
    );

    fireEvent.click(screen.getByRole("button", { name: "Collapse Skills" }));
    expect(
      screen.getByRole("button", { name: "Skills 1", expanded: false }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", askToAddSkill)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Expand Skills" }));
    expect(screen.getAllByRole("button", askToAddSkill)).toHaveLength(1);
  });
});

describe("the phone drawer's lists", () => {
  function Lists(): ReactNode {
    const bots = useOpenTaskBots(EPIC_ID);
    return (
      <>
        <TaskPanelBotsTab
          epicId={EPIC_ID}
          tabId={tabId}
          sessionHostId={HOST_ID}
          bots={bots}
          frontBotId={null}
        />
        <TaskPanelSkillsTab
          epicId={EPIC_ID}
          sessionHostId={HOST_ID}
          bots={bots}
          frontBotId={null}
        />
      </>
    );
  }

  it("keeps each list's own heading, with its count and add button, and no Select workers while nothing holds a selection", async () => {
    putSkills(["greeter"]);
    render(<Lists />, { wrapper: Providers });

    const botsHeading = screen.getByText("Bots", { exact: true });
    expect(botsHeading.parentElement?.textContent).toContain("1");
    expect(screen.getAllByRole("button", { name: "Add a bot" })).toHaveLength(
      1,
    );
    const skillsHeading = screen.getByText("Skills", { exact: true });
    expect(skillsHeading.parentElement?.textContent).toContain("1");
    expect(
      screen.getAllByRole("button", { name: "Ask a bot to add a skill" }),
    ).toHaveLength(1);

    const user = userEvent.setup();
    await user.click(screen.getByTestId("task-panel-bots-filter"));
    await screen.findByRole("menuitemcheckbox", { name: "Show workers" });
    expect(screen.queryByTestId("task-panel-bots-select-workers")).toBeNull();
    await user.keyboard("{Escape}");

    await user.click(screen.getByTestId("epic-sidebar-more-chats"));
    await screen.findByRole("menuitem", { name: "Collapse all" });
    expect(screen.queryByTestId("task-panel-bots-select-workers")).toBeNull();
  });
});
