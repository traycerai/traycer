import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
  type RenderResult,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import * as Y from "yjs";
import type { ChatRecordSummaryV110 } from "@traycer/protocol/host/epic/chat-records";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { TILE_KIND_PUBLISHED_CHAT } from "@/stores/epics/canvas/tile-kinds";
import { usePanelHeaderSearchStore } from "@/stores/epics/panel-header-search-store";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DndContext } from "@dnd-kit/core";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  ChatTreeSurfaceContext,
  type ChatTreeSurface,
} from "@/components/epic-canvas/sidebar/chat-tree-surface";
import {
  createNotificationIndicatorsStore,
  NotificationIndicatorsContext,
} from "@/components/notifications/notification-indicator-context";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { ChatTreePanelBody } from "@/components/epic-canvas/sidebar/epic-sidebar-chat-tree";
import { CHAT_TREE_MESSAGE_HITS_NONE } from "@/components/epic-canvas/sidebar/epic-sidebar-message-hits-state";
import { useAgentActivityStore } from "@/stores/agent-activity-store";
import {
  CHAT_OWNERSHIP,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import { useChatTreeViewStore } from "@/stores/epics/chat-tree-view-store";
import { revealChatInTaskPanel } from "@/components/task-bots/task-panel/task-panel-reveal";
import { useEpicSidebarExpansionStore } from "@/stores/epics/epic-sidebar-expansion-store";
import { requestSidebarNodeReveal } from "@/stores/epics/sidebar-node-reveal-store";
import { useSidebarNodeRevealStore } from "@/stores/epics/sidebar-node-reveal-store";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { chatTreeLayout } from "@/__tests__/chat-tree-virtual-layout";
import { setCloudChats } from "./chat-tree-host-mocks";
import { cloudSummary } from "./chat-tree-row-fixtures";
import {
  EPIC_ID,
  TAB_ID,
  mountedChatIds,
  openChatSession,
  type SeedChat,
} from "./chat-tree-test-support";

/**
 * The Workers tree's bot picker and "Working" switch, through the real panel over a seeded task of two bots. Work comes from the
 * agent-activity store; what waits on the person and what failed from the
 * indicator context the panel reads.
 */

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (await import("@/__tests__/chat-tree-virtual-layout")).mockReactVirtual(
    importOriginal,
  ),
);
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
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: () => undefined }),
}));

const HOST = "host-a";

/**
 * botA: a1 (newest), a2 -> a2x (the deep worker), a3 (oldest).
 * botB: b1.
 */
const CHATS: SeedChat[] = [
  { id: "botA", parentId: null, updatedAt: 900_000 },
  { id: "a1", parentId: "botA", updatedAt: 800_000 },
  { id: "a2", parentId: "botA", updatedAt: 700_000 },
  { id: "a2x", parentId: "a2", updatedAt: 650_000 },
  { id: "a3", parentId: "botA", updatedAt: 600_000 },
  { id: "botB", parentId: null, updatedAt: 500_000 },
  { id: "b1", parentId: "botB", updatedAt: 400_000 },
];

interface IndicatorFlags {
  readonly pendingApproval?: boolean;
  readonly unreadFailure?: boolean;
}

function indicatorsOf(byChat: Readonly<Record<string, IndicatorFlags>>) {
  const chats = Object.fromEntries(
    Object.entries(byChat).map(([id, flags]) => [
      id,
      {
        pendingApproval: flags.pendingApproval ?? false,
        pendingInterview: false,
        pendingFork: false,
        unreadFailure: flags.unreadFailure ?? false,
        unreadDone: false,
        unreadCount: 1,
      },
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

let session: OpenedStoreForTest | null = null;

function renderPanel(
  opened: OpenedStoreForTest,
  byChat: Readonly<Record<string, IndicatorFlags>>,
  surface: ChatTreeSurface | null,
): RenderResult {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <NotificationIndicatorsContext
        value={createNotificationIndicatorsStore(indicatorsOf(byChat))}
      >
        <EpicSessionContext.Provider value={opened}>
          <DndContext sensors={[]}>
            <TooltipProvider delayDuration={150}>
              <ChatTreeSurfaceContext.Provider value={surface}>
                <ChatTreePanelBody
                  epicId={EPIC_ID}
                  tabId={TAB_ID}
                  messageHits={CHAT_TREE_MESSAGE_HITS_NONE}
                />
              </ChatTreeSurfaceContext.Provider>
            </TooltipProvider>
          </DndContext>
        </EpicSessionContext.Provider>
      </NotificationIndicatorsContext>
    </QueryClientProvider>,
  );
}

function mountWith(
  chats: readonly SeedChat[],
  byChat: Readonly<Record<string, IndicatorFlags>>,
  surface: ChatTreeSurface | null,
): void {
  session = openChatSession(chats);
  renderPanel(session, byChat, surface);
}

function mount(
  chats: readonly SeedChat[],
  byChat: Readonly<Record<string, IndicatorFlags>>,
): void {
  mountWith(chats, byChat, null);
}

/** A chat's tile comes to the front of the task's canvas. */
function bringToFront(chatId: string): void {
  act(() => {
    const store = useEpicCanvasStore.getState();
    if (store.tabsById[TAB_ID] === undefined) {
      store.openEpicTabWithId(TAB_ID, EPIC_ID, "Task");
    }
    store.openTileInTab(
      TAB_ID,
      makeOpenableNodeRef({
        id: chatId,
        instanceId: `tile-${chatId}`,
        type: "chat",
        name: chatId,
        hostId: HOST,
      }),
    );
  });
}

beforeEach(() => {
  chatTreeLayout.reset();
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    value: vi.fn(),
    configurable: true,
    writable: true,
  });
  setCloudChats([]);
});

afterEach(() => {
  cleanup();
  session?.dispose();
  session = null;
  useChatTreeViewStore.setState({ viewByTabId: {} });
  usePanelHeaderSearchStore.getState().closeSearch(TAB_ID, "chats");
  useLeftPanelStore.getState().setChatOwnership(EPIC_ID, CHAT_OWNERSHIP.All);
  useAgentActivityStore.setState({ byHost: new Map() });
  useEpicCanvasStore.setState({ canvasByTabId: {}, tabsById: {} });
  useEpicSidebarExpansionStore.setState({
    userExpandedByScope: {},
    userCollapsedByScope: {},
  });
  useSidebarNodeRevealStore.setState({
    requestsByViewTabId: {},
    visibleByViewTabId: {},
  });
});

/** The person picks All bots while `anchor` is the bot in front. */
function pickAll(anchor: string): void {
  act(() => {
    useChatTreeViewStore.getState().pickBot(TAB_ID, { bot: null, anchor });
  });
}

function surfaceOf(searchQuery: string | null): ChatTreeSurface {
  return {
    onRowActivated: () => undefined,
    revealRowControls: false,
    searchQuery,
    startNewChat: () => undefined,
    newChatUnavailable: false,
    addBot: null,
  };
}

function levelOf(chatId: string): string | null {
  return (
    screen
      .getByTestId(`epic-sidebar-item-${chatId}`)
      .closest('[role="treeitem"]')
      ?.getAttribute("aria-level") ?? null
  );
}

async function pickBotNumber(index: number): Promise<void> {
  await userEvent.click(screen.getByTestId("chat-tree-bot-picker"));
  await userEvent.click(screen.getAllByTestId("chat-tree-bot-option")[index]);
}

describe("the bot picker", () => {
  it("appears with two bots and lists each with its worker count", async () => {
    mount(CHATS, {});
    await userEvent.click(screen.getByTestId("chat-tree-bot-picker"));
    const options = screen
      .getAllByTestId("chat-tree-bot-option")
      .map((option) => option.textContent);
    expect(options).toEqual([
      expect.stringMatching(/All bots\s*·\s*5/),
      expect.stringMatching(/Title botA\s*·\s*4/),
      expect.stringMatching(/Title botB\s*·\s*1/),
    ]);
  });

  it("is absent with one bot, while the Working switch stays", () => {
    mount(
      CHATS.filter((chat) => chat.id !== "botB" && chat.id !== "b1"),
      {},
    );
    expect(screen.queryByTestId("chat-tree-bot-picker")).toBeNull();
    expect(screen.getByTestId("chat-tree-working")).toBeTruthy();
  });

  it("draws no bar for a task with no bot", () => {
    mount([], {});
    expect(screen.queryByTestId("chat-tree-filter-bar")).toBeNull();
  });

  it("shows every bot as it is on main: each bot a row over its workers", () => {
    mount(CHATS, {});
    expect(mountedChatIds()).toEqual(["botA", "a1", "a2", "a3", "botB", "b1"]);
  });

  it("with one bot picked draws no row for it, and its children at level 1 with the hierarchy under them", async () => {
    mount(CHATS, {});
    await pickBotNumber(1);
    // The picked bot's children are the top rows, open as roots are.
    expect(mountedChatIds()).toEqual(["a1", "a2", "a2x", "a3"]);
    expect(screen.queryByTestId("epic-sidebar-item-botA")).toBeNull();
    expect(screen.queryByTestId("epic-sidebar-item-botB")).toBeNull();
    expect(screen.queryByTestId("epic-sidebar-item-b1")).toBeNull();
    expect(levelOf("a1")).toBe("1");
    expect(levelOf("a2")).toBe("1");
    expect(levelOf("a2x")).toBe("2");
  });

  it("brings the bot rows back for All bots", async () => {
    mount(CHATS, {});
    await pickBotNumber(1);
    await pickBotNumber(0);
    expect(mountedChatIds()).toContain("botA");
    expect(mountedChatIds()).toContain("botB");
  });

  it("leaves cloud-only rows and rows being created out under a bot", async () => {
    setCloudChats([cloudSummary("cloud-1", null, "Cloud chat")]);
    act(() => {
      useEpicCanvasStore.setState({
        pendingRootCreatesByEpic: {
          [EPIC_ID]: [{ id: "pending-1", name: "New" }],
        },
      });
    });
    mount(CHATS, {});
    expect(
      screen.queryByTestId("epic-sidebar-cloud-item-cloud-1"),
    ).not.toBeNull();
    expect(screen.queryByTestId("epic-sidebar-pending-create")).not.toBeNull();
    await pickBotNumber(1);
    expect(screen.queryByTestId("epic-sidebar-cloud-item-cloud-1")).toBeNull();
    expect(screen.queryByTestId("epic-sidebar-pending-create")).toBeNull();
    act(() => {
      useEpicCanvasStore.setState({ pendingRootCreatesByEpic: {} });
    });
  });

  it("says so when the picked bot has no workers yet", async () => {
    mount(
      [
        { id: "botA", parentId: null, updatedAt: 900_000 },
        { id: "botB", parentId: null, updatedAt: 500_000 },
        { id: "b1", parentId: "botB", updatedAt: 400_000 },
      ],
      {},
    );
    await pickBotNumber(1);
    expect(screen.getByText("This bot has no workers yet.")).toBeTruthy();
    expect(screen.queryByTestId("epic-sidebar-item-botB")).toBeNull();
  });
});

describe("the filter follows the bot in front", () => {
  it("shows the bot whose chat is in front, a deep worker included, and moves with the front", () => {
    mount(CHATS, {});
    bringToFront("a2x");
    expect(mountedChatIds()).toEqual(["a1", "a2", "a2x", "a3"]);
    bringToFront("b1");
    expect(mountedChatIds()).toEqual(["b1"]);
  });

  it("holds a hand pick while the same bot stays in front, and gives way to another bot", () => {
    mount(CHATS, {});
    bringToFront("a1");
    pickAll("botA");
    expect(mountedChatIds()).toContain("botB");
    bringToFront("a2");
    expect(mountedChatIds()).toContain("botB");
    bringToFront("b1");
    expect(mountedChatIds()).toEqual(["b1"]);
  });

  it("holds a pick made on A again when A comes back to the front, which is accepted", () => {
    mount(CHATS, {});
    bringToFront("a1");
    pickAll("botA");
    bringToFront("b1");
    expect(mountedChatIds()).toEqual(["b1"]);
    bringToFront("a1");
    expect(mountedChatIds()).toContain("botB");
  });

  it("shows every bot when the picked bot is no longer in the task", () => {
    mount(CHATS, {});
    act(() => {
      useChatTreeViewStore
        .getState()
        .pickBot(TAB_ID, { bot: "gone", anchor: null });
    });
    expect(mountedChatIds()).toContain("botA");
    expect(mountedChatIds()).toContain("botB");
  });

  it("shows the whole tree of a task with one bot, whatever is in front", () => {
    mount(
      CHATS.filter((chat) => chat.id !== "botB" && chat.id !== "b1"),
      {},
    );
    bringToFront("a1");
    expect(mountedChatIds()).toEqual(["botA", "a1", "a2", "a3"]);
  });
});

describe("the Working switch", () => {
  it("keeps the working worker with its ancestors, drops idle rows, and says so when none work", async () => {
    mount(CHATS, {});
    setWorking(["a2x"]);
    await userEvent.click(screen.getByTestId("chat-tree-working"));
    expect(mountedChatIds()).toEqual(["botA", "a2", "a2x"]);

    setWorking([]);
    expect(
      await screen.findByTestId("epic-chat-sidebar-working-empty"),
    ).toBeTruthy();
    expect(screen.getByText("No workers are working.")).toBeTruthy();
  });

  it("keeps a chat that waits on the person, and leaves a failed one out", async () => {
    mount(CHATS, {
      a1: { pendingApproval: true },
      a3: { unreadFailure: true },
    });
    await userEvent.click(screen.getByTestId("chat-tree-working"));
    expect(mountedChatIds()).toEqual(["botA", "a1"]);
  });

  it("combines with a picked bot", async () => {
    mount(CHATS, {});
    setWorking(["a1", "b1"]);
    await pickBotNumber(2);
    await userEvent.click(screen.getByTestId("chat-tree-working"));
    expect(mountedChatIds()).toEqual(["b1"]);
  });

  it("leaves cloud-only rows out", async () => {
    setCloudChats([cloudSummary("cloud-1", null, "Cloud chat")]);
    mount(CHATS, {});
    setWorking(["a1"]);
    expect(
      screen.queryByTestId("epic-sidebar-cloud-item-cloud-1"),
    ).not.toBeNull();
    await userEvent.click(screen.getByTestId("chat-tree-working"));
    expect(screen.queryByTestId("epic-sidebar-cloud-item-cloud-1")).toBeNull();
  });
});

describe("a reveal widens the filter", () => {
  it("switches Working off for a chat that does not work", async () => {
    mount(CHATS, {});
    setWorking(["a1"]);
    await userEvent.click(screen.getByTestId("chat-tree-working"));
    expect(mountedChatIds()).not.toContain("b1");

    act(() => {
      revealChatInTaskPanel(opened(), TAB_ID, "b1");
    });

    await waitFor(() => {
      expect(mountedChatIds()).toContain("b1");
    });
    expect(chatTreeViewOf(TAB_ID).working).toBe(false);
  });

  it("shows every bot for a chat of another bot, and switches Working off when the chat is outside the shown bot's working rows", async () => {
    mount(CHATS, {});
    setWorking(["a1", "b1"]);
    bringToFront("a1");
    await userEvent.click(screen.getByTestId("chat-tree-working"));
    expect(mountedChatIds()).not.toContain("b1");

    act(() => {
      revealChatInTaskPanel(opened(), TAB_ID, "b1");
    });

    await waitFor(() => {
      expect(mountedChatIds()).toContain("b1");
    });
    expect(chatTreeViewOf(TAB_ID).working).toBe(false);
    expect(chatTreeViewOf(TAB_ID).pick?.bot).toBeNull();
  });

  it("is drawn under All bots when the panel was closed while the front moved", () => {
    mount(CHATS, {});
    bringToFront("b1");
    bringToFront("a1");
    expect(mountedChatIds()).toEqual(["a1", "a2", "a2x", "a3"]);
    cleanup();

    act(() => {
      revealChatInTaskPanel(opened(), TAB_ID, "b1");
    });
    renderPanel(opened(), {}, null);

    expect(mountedChatIds()).toContain("b1");
    expect(mountedChatIds()).toContain("botA");
    expect(screen.getByTestId("chat-tree-bot-picker").textContent).toContain(
      "All bots",
    );
  });

  it("leaves a manual pick and Working as they were for an artifact", async () => {
    mount(CHATS, {});
    seedArtifact(opened(), "spec-1");
    setWorking(["a1"]);
    await pickBotNumber(1);
    await userEvent.click(screen.getByTestId("chat-tree-working"));

    act(() => {
      requestSidebarNodeReveal(TAB_ID, "spec-1");
    });

    const view = chatTreeViewOf(TAB_ID);
    expect(view.working).toBe(true);
    expect(view.pick?.bot).toBe("botA");
    expect(mountedChatIds()).toEqual(["a1"]);
  });
});

describe("where the filter bar shows", () => {
  it("shows under a drawer-style surface that owns no query", () => {
    mountWith(CHATS, {}, surfaceOf(null));
    expect(screen.getByTestId("chat-tree-filter-bar")).toBeTruthy();
    expect(screen.getByTestId("chat-tree-bot-picker")).toBeTruthy();
  });

  it("is absent under a surface that owns a query, and the tree is unfiltered", () => {
    mountWith(CHATS, {}, surfaceOf(""));
    expect(screen.queryByTestId("chat-tree-filter-bar")).toBeNull();
    bringToFront("a1");
    expect(mountedChatIds()).toContain("botB");
  });

  it("leaves the shared pick and Working untouched when a surface with its own search is mounted", () => {
    act(() => {
      useChatTreeViewStore
        .getState()
        .pickBot(TAB_ID, { bot: "botA", anchor: "botB" });
      useChatTreeViewStore.getState().setWorking(TAB_ID, true);
    });
    mountWith(CHATS, {}, surfaceOf(""));
    bringToFront("b1");
    expect(chatTreeViewOf(TAB_ID)).toEqual({
      pick: { bot: "botA", anchor: "botB" },
      working: true,
    });
    expect(mountedChatIds()).toContain("botA");
  });
});

/** The host states `chat`'s kind, as its chat record does. */
function stateKind(
  opened: OpenedStoreForTest,
  chat: SeedChat,
  chatKind: "bot" | "agent",
): void {
  const record: ChatRecordSummaryV110 = {
    chatId: chat.id,
    ownerUserId: "user-1",
    originHostId: HOST,
    title: `Title ${chat.id}`,
    isTitleEditedByUser: false,
    parentChatId: chat.parentId,
    createdAt: 1,
    updatedAt: chat.updatedAt,
    archived: false,
    archivedAt: null,
    runSettingsSummary: null,
    revision: 1,
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    pendingMove: false,
    publicId: null,
    chatKind,
  };
  act(() => {
    opened.store.getState().applyChatRecords([record], null);
  });
}

function removeChats(opened: OpenedStoreForTest, ids: readonly string[]): void {
  const chats = opened.doc.getMap<unknown>("epic").get("chats");
  if (!(chats instanceof Y.Map)) throw new Error("the doc has no chats map");
  act(() => {
    opened.doc.transact(() => {
      for (const id of ids) chats.delete(id);
    });
  });
}

function seedArtifact(opened: OpenedStoreForTest, artifactId: string): void {
  const epic = opened.doc.getMap<unknown>("epic");
  const artifacts = epic.get("artifacts");
  if (!(artifacts instanceof Y.Map)) throw new Error("no artifacts map");
  const entry = new Y.Map<unknown>();
  entry.set("id", artifactId);
  entry.set("kind", "spec");
  entry.set("title", "A spec");
  entry.set("parentId", null);
  entry.set("createdAt", 0);
  entry.set("updatedAt", 0);
  act(() => {
    artifacts.set(artifactId, entry);
  });
}

function cloudRow(
  chatId: string,
  parentChatId: string | null,
  chatKind: "bot" | "agent",
): CloudChatSummaryV13 {
  return {
    ...cloudSummary(chatId, parentChatId, `Cloud ${chatId}`),
    chatKind,
    isOwnedByViewer: false,
  };
}

function chatTreeViewOf(tabId: string) {
  return (
    useChatTreeViewStore.getState().viewByTabId[tabId] ?? {
      pick: null,
      working: false,
    }
  );
}

function opened(): OpenedStoreForTest {
  if (session === null) throw new Error("nothing is mounted");
  return session;
}

function cloudItem(chatId: string): HTMLElement | null {
  return screen.queryByTestId(`epic-sidebar-cloud-item-${chatId}`);
}

describe("a bot named anywhere in the tree", () => {
  const NESTED: SeedChat[] = [
    { id: "A", parentId: null, updatedAt: 900_000 },
    { id: "a1", parentId: "A", updatedAt: 800_000 },
    { id: "B", parentId: null, updatedAt: 700_000 },
    { id: "b1", parentId: "B", updatedAt: 600_000 },
    { id: "C", parentId: "B", updatedAt: 500_000 },
    { id: "c1", parentId: "C", updatedAt: 400_000 },
  ];

  function mountNested(): void {
    mount(NESTED, {});
    stateKind(opened(), NESTED[4], "bot");
  }

  it("lists the nested bot in the picker with its own worker count", async () => {
    mountNested();
    await userEvent.click(screen.getByTestId("chat-tree-bot-picker"));
    const options = screen
      .getAllByTestId("chat-tree-bot-option")
      .map((option) => option.textContent);
    expect(options).toEqual([
      expect.stringMatching(/All bots\s*·\s*3/),
      expect.stringMatching(/Title A\s*·\s*1/),
      expect.stringMatching(/Title B\s*·\s*1/),
      expect.stringMatching(/Title C\s*·\s*1/),
    ]);
  });

  it("follows a worker of the nested bot to that bot, and shows the worker at level 1", () => {
    mountNested();
    bringToFront("c1");
    expect(mountedChatIds()).toEqual(["c1"]);
    expect(levelOf("c1")).toBe("1");
  });

  it("hides the nested bot and its workers when the outer bot is picked", async () => {
    mountNested();
    await pickBotNumber(2);
    expect(mountedChatIds()).toEqual(["b1"]);
    expect(screen.queryByTestId("epic-sidebar-item-C")).toBeNull();
    expect(screen.queryByTestId("epic-sidebar-item-c1")).toBeNull();
  });
});

describe("Working when the last local bot goes", () => {
  it("shows a loose cloud row again, with the switch gone and its value kept", async () => {
    setCloudChats([cloudRow("loose-cloud", null, "agent")]);
    mount(
      [
        { id: "A", parentId: null, updatedAt: 900_000 },
        { id: "a1", parentId: "A", updatedAt: 800_000 },
      ],
      {},
    );
    await userEvent.click(screen.getByTestId("chat-tree-working"));
    expect(cloudItem("loose-cloud")).toBeNull();

    removeChats(opened(), ["A", "a1"]);

    await waitFor(() => {
      expect(cloudItem("loose-cloud")).not.toBeNull();
    });
    expect(screen.queryByTestId("chat-tree-working")).toBeNull();
    expect(screen.queryByText("No workers are working.")).toBeNull();
    expect(chatTreeViewOf(TAB_ID).working).toBe(true);
  });
});

describe("a teammate's bot, and loose workers", () => {
  const LOCAL: SeedChat[] = [
    { id: "A", parentId: null, updatedAt: 900_000 },
    { id: "a1", parentId: "A", updatedAt: 800_000 },
    { id: "loose", parentId: null, updatedAt: 700_000 },
  ];

  function mountMixed(): void {
    setCloudChats([
      cloudRow("tbot", null, "bot"),
      cloudRow("tw1", "tbot", "agent"),
      cloudRow("tstray", "gone-parent", "agent"),
    ]);
    mount(LOCAL, {});
    stateKind(opened(), LOCAL[2], "agent");
  }

  it("lists the cloud bot beside the local one, and All bots counts every worker drawn", async () => {
    mountMixed();
    await userEvent.click(screen.getByTestId("chat-tree-bot-picker"));
    const options = screen
      .getAllByTestId("chat-tree-bot-option")
      .map((option) => option.textContent);
    expect(options).toEqual([
      expect.stringMatching(/All bots\s*·\s*4/),
      expect.stringMatching(/Title A\s*·\s*1/),
      expect.stringMatching(/Cloud tbot\s*·\s*1/),
    ]);
  });

  it("with the cloud bot picked, shows its cloud workers on top and no local row of the other bot", async () => {
    mountMixed();
    await pickBotNumber(2);
    expect(cloudItem("tw1")).not.toBeNull();
    expect(cloudItem("tstray")).toBeNull();
    expect(cloudItem("tbot")).toBeNull();
    expect(mountedChatIds()).toEqual(["tw1"]);
  });

  it("with the local bot picked, shows a worker of its own and no cloud row", async () => {
    mountMixed();
    await pickBotNumber(1);
    expect(mountedChatIds()).toEqual(["a1"]);
    expect(cloudItem("tw1")).toBeNull();
  });
});

function publishedTile(chatId: string, ownerUserId: string, taskId: string) {
  return {
    id: `published-${chatId}`,
    instanceId: `tile-published-${chatId}`,
    type: TILE_KIND_PUBLISHED_CHAT,
    name: chatId,
    hostId: HOST,
    taskId,
    chatId,
    ownerUserId,
    ownerHostId: HOST,
  } as const;
}

function openPublished(
  chatId: string,
  ownerUserId: string,
  taskId: string,
): void {
  act(() => {
    const store = useEpicCanvasStore.getState();
    store.openEpicTabWithId(TAB_ID, EPIC_ID, "Task");
    store.openTileInTab(TAB_ID, publishedTile(chatId, ownerUserId, taskId));
  });
}

describe("following a published copy in front", () => {
  const OWNED: SeedChat[] = CHATS.map((chat) => ({ ...chat, userId: "me" }));

  it("follows a published copy of my own worker to its bot", () => {
    mount(OWNED, {});
    openPublished("b1", "me", EPIC_ID);
    expect(mountedChatIds()).toEqual(["b1"]);
  });

  it("does not take a teammate's published chat with the id of my worker for my worker", () => {
    mount(OWNED, {});
    openPublished("b1", "teammate", EPIC_ID);
    expect(mountedChatIds()).toContain("botA");
    expect(mountedChatIds()).toContain("botB");
  });
});

describe("a search over the Workers tree", () => {
  it("hides the bar and lets every bot's matches show, then brings the pick back", async () => {
    mount(CHATS, {});
    await pickBotNumber(1);
    expect(mountedChatIds()).toEqual(["a1", "a2", "a2x", "a3"]);

    act(() => {
      usePanelHeaderSearchStore.getState().openSearch(TAB_ID, "chats", "");
      usePanelHeaderSearchStore
        .getState()
        .setSearchQuery(TAB_ID, "chats", "b1");
    });

    expect(screen.queryByTestId("chat-tree-filter-bar")).toBeNull();
    expect(mountedChatIds()).toContain("b1");
    expect(screen.getByText("1 worker result.")).toBeTruthy();

    act(() => {
      usePanelHeaderSearchStore.getState().closeSearch(TAB_ID, "chats");
    });

    expect(screen.getByTestId("chat-tree-filter-bar")).toBeTruthy();
    expect(mountedChatIds()).toEqual(["a1", "a2", "a2x", "a3"]);
  });
});

describe("the bot mascot in the picker", () => {
  it("shows in each bot's choice and in the closed control for a picked bot, not for All bots", async () => {
    mount(CHATS, {});
    const picker = screen.getByTestId("chat-tree-bot-picker");
    expect(within(picker).queryByTestId("bot-mascot-botA")).toBeNull();

    await userEvent.click(picker);
    const [all, first, second] = screen.getAllByTestId("chat-tree-bot-option");
    expect(within(all).queryByTestId(/^bot-mascot-/)).toBeNull();
    expect(within(first).getByTestId("bot-mascot-botA")).toBeTruthy();
    expect(within(second).getByTestId("bot-mascot-botB")).toBeTruthy();

    await userEvent.click(first);
    expect(
      within(screen.getByTestId("chat-tree-bot-picker")).getByTestId(
        "bot-mascot-botA",
      ),
    ).toBeTruthy();
  });
});

describe("the picker and the tree agree", () => {
  it("lists and counts only the bots the Ownership filter keeps, with none shown empty", async () => {
    setCloudChats([
      cloudRow("tbot1", null, "bot"),
      cloudRow("tw1", "tbot1", "agent"),
      cloudRow("tbot2", null, "bot"),
      cloudRow("tw2", "tbot2", "agent"),
    ]);
    mount(CHATS, {});
    bringToFront("a1");

    act(() => {
      useLeftPanelStore
        .getState()
        .setChatOwnership(EPIC_ID, CHAT_OWNERSHIP.Others);
    });

    await userEvent.click(screen.getByTestId("chat-tree-bot-picker"));
    const options = screen
      .getAllByTestId("chat-tree-bot-option")
      .map((option) => option.textContent);
    expect(options).toEqual([
      expect.stringMatching(/All bots\s*·\s*2/),
      expect.stringMatching(/Cloud tbot1\s*·\s*1/),
      expect.stringMatching(/Cloud tbot2\s*·\s*1/),
    ]);
    expect(screen.queryByText("This bot has no workers yet.")).toBeNull();
    expect(cloudItem("tw1")).not.toBeNull();
    expect(cloudItem("tw2")).not.toBeNull();
  });
});

describe("Working under a picked bot", () => {
  const DEEP: SeedChat[] = [
    { id: "botA", parentId: null, updatedAt: 900_000 },
    { id: "a1", parentId: "botA", updatedAt: 800_000 },
    { id: "a2", parentId: "botA", updatedAt: 700_000 },
    { id: "a2x", parentId: "a2", updatedAt: 650_000 },
    { id: "C", parentId: "a2", updatedAt: 640_000 },
    { id: "c1", parentId: "C", updatedAt: 630_000 },
    { id: "a3", parentId: "botA", updatedAt: 600_000 },
    { id: "botB", parentId: null, updatedAt: 500_000 },
    { id: "b1", parentId: "botB", updatedAt: 400_000 },
  ];

  it("keeps A's own working rows with their ancestors and nothing of the bot nested under an idle worker", async () => {
    mount(DEEP, {});
    stateKind(opened(), DEEP[4], "bot");
    bringToFront("a1");
    setWorking(["c1", "a2x", "a3"]);

    await userEvent.click(screen.getByTestId("chat-tree-working"));

    expect(mountedChatIds()).toEqual(["a2", "a2x", "a3"]);
    expect(screen.queryByTestId("epic-sidebar-item-C")).toBeNull();
    expect(screen.queryByTestId("epic-sidebar-item-c1")).toBeNull();
  });

  it("says no worker is working when only the nested bot's worker runs", async () => {
    mount(DEEP, {});
    stateKind(opened(), DEEP[4], "bot");
    bringToFront("a1");
    setWorking(["c1"]);

    await userEvent.click(screen.getByTestId("chat-tree-working"));

    expect(screen.getByText("No workers are working.")).toBeTruthy();
  });
});

describe("a search with Working on in a task of cloud bots only", () => {
  it("keeps Working on, stored and applied, once the search clears", async () => {
    setCloudChats([
      cloudRow("tbot", null, "bot"),
      cloudRow("tw1", "tbot", "agent"),
    ]);
    mount([], {});
    await userEvent.click(screen.getByTestId("chat-tree-working"));
    expect(screen.getByText("No workers are working.")).toBeTruthy();

    act(() => {
      usePanelHeaderSearchStore.getState().openSearch(TAB_ID, "chats", "");
      usePanelHeaderSearchStore
        .getState()
        .setSearchQuery(TAB_ID, "chats", "tw1");
    });
    expect(screen.queryByTestId("chat-tree-filter-bar")).toBeNull();
    expect(chatTreeViewOf(TAB_ID).working).toBe(true);

    act(() => {
      usePanelHeaderSearchStore.getState().closeSearch(TAB_ID, "chats");
    });

    expect(chatTreeViewOf(TAB_ID).working).toBe(true);
    expect(
      screen.getByTestId("chat-tree-working").getAttribute("aria-checked"),
    ).toBe("true");
    expect(screen.getByText("No workers are working.")).toBeTruthy();
  });
});

/** The reveal request of the tab has been served: the panel cleared it. */
function revealServed(): boolean {
  return (
    useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB_ID] ===
    undefined
  );
}

describe("a reveal the Workers filter would hide", () => {
  const CLOUD_TASK = "task-1";
  const WITH_CLOUD_BOT: SeedChat[] = [
    { id: "botA", parentId: null, updatedAt: 900_000 },
    { id: "a1", parentId: "botA", updatedAt: 800_000 },
    { id: "a2", parentId: "botA", updatedAt: 700_000 },
  ];

  function mountWithCloudBot(): void {
    setCloudChats([
      cloudRow("cbot", null, "bot"),
      cloudRow("cw", "cbot", "agent"),
    ]);
    mount(WITH_CLOUD_BOT, {});
  }

  it.each(["a1", "a2"])(
    "draws and serves %s of another bot with a cloud bot picked, and leaves All bots picked",
    async (chatId) => {
      mountWithCloudBot();
      bringToFront("a1");
      await pickBotNumber(2);
      expect(mountedChatIds()).not.toContain("a1");

      act(() => {
        revealChatInTaskPanel(opened(), TAB_ID, chatId);
      });

      await waitFor(() => {
        expect(mountedChatIds()).toContain(chatId);
      });
      await waitFor(() => {
        expect(revealServed()).toBe(true);
      });
      expect(chatTreeViewOf(TAB_ID).pick?.bot).toBeNull();
    },
  );

  it("does the same when the panel is closed at the reveal call and opened after", async () => {
    mountWithCloudBot();
    bringToFront("a1");
    await pickBotNumber(2);
    cleanup();

    act(() => {
      revealChatInTaskPanel(opened(), TAB_ID, "a2");
    });
    renderPanel(opened(), {}, null);

    await waitFor(() => {
      expect(mountedChatIds()).toContain("a2");
    });
    await waitFor(() => {
      expect(revealServed()).toBe(true);
    });
    expect(chatTreeViewOf(TAB_ID).pick?.bot).toBeNull();
  });

  it("serves the request for a running local worker with Ownership on Others, a cloud worker in front and Working on", async () => {
    setCloudChats([
      cloudRow("tbot", null, "bot"),
      cloudRow("tw1", "tbot", "agent"),
    ]);
    mount(CHATS, {});
    openPublished("tw1", "user-1", CLOUD_TASK);
    act(() => {
      useLeftPanelStore
        .getState()
        .setChatOwnership(EPIC_ID, CHAT_OWNERSHIP.Others);
    });
    setWorking(["b1"]);
    await userEvent.click(screen.getByTestId("chat-tree-working"));

    act(() => {
      revealChatInTaskPanel(opened(), TAB_ID, "b1");
    });
    await waitFor(() => {
      expect(revealServed()).toBe(true);
    });
  });

  it("serves the row, and ends Working, when the work ends between the reveal and the panel opening", async () => {
    mount(CHATS, {});
    setWorking(["b1"]);
    await userEvent.click(screen.getByTestId("chat-tree-working"));
    cleanup();

    act(() => {
      revealChatInTaskPanel(opened(), TAB_ID, "b1");
    });
    setWorking([]);
    renderPanel(opened(), {}, null);

    await waitFor(() => {
      expect(mountedChatIds()).toContain("b1");
    });
    await waitFor(() => {
      expect(revealServed()).toBe(true);
    });
    expect(chatTreeViewOf(TAB_ID).working).toBe(false);
  });

  it("keeps All bots picked while moving between two published workers of one cloud bot", async () => {
    setCloudChats([
      cloudRow("tbot", null, "bot"),
      cloudRow("tw1", "tbot", "agent"),
      cloudRow("tw2", "tbot", "agent"),
    ]);
    mount(WITH_CLOUD_BOT, {});
    openPublished("tw1", "user-1", CLOUD_TASK);
    await pickBotNumber(0);
    expect(mountedChatIds()).toContain("botA");

    openPublished("tw2", "user-1", CLOUD_TASK);

    expect(mountedChatIds()).toContain("botA");
    expect(chatTreeViewOf(TAB_ID).pick?.bot).toBeNull();
  });

  it("leaves a pick that already shows the revealed worker alone, even with a cloud chat in front", async () => {
    setCloudChats([cloudRow("cstray", "gone-parent", "agent")]);
    mount(CHATS, {});
    openPublished("cstray", "user-1", CLOUD_TASK);
    await pickBotNumber(1);

    act(() => {
      revealChatInTaskPanel(opened(), TAB_ID, "a1");
    });

    await waitFor(() => {
      expect(revealServed()).toBe(true);
    });
    expect(chatTreeViewOf(TAB_ID).pick?.bot).toBe("botA");
    expect(mountedChatIds()).toEqual(["a1", "a2", "a2x", "a3"]);
  });

  it("leaves a pick alone for a worker it already shows with nothing in front", async () => {
    mount(CHATS, {});
    await pickBotNumber(1);

    act(() => {
      revealChatInTaskPanel(opened(), TAB_ID, "a3");
    });

    await waitFor(() => {
      expect(revealServed()).toBe(true);
    });
    expect(chatTreeViewOf(TAB_ID).pick?.bot).toBe("botA");
  });
});
