import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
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
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import { useChatTreeViewStore } from "@/stores/epics/chat-tree-view-store";
import { useEpicSidebarExpansionStore } from "@/stores/epics/epic-sidebar-expansion-store";
import { requestSidebarNodeReveal } from "@/stores/epics/sidebar-node-reveal-store";
import { useSidebarNodeRevealStore } from "@/stores/epics/sidebar-node-reveal-store";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { chatTreeLayout } from "@/__tests__/chat-tree-virtual-layout";
import { setCloudChats } from "./chat-tree-host-mocks";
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

function mount(
  chats: readonly SeedChat[],
  byChat: Readonly<Record<string, IndicatorFlags>>,
  surface: ChatTreeSurface | null = null,
): void {
  session = openChatSession(chats);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <NotificationIndicatorsContext
        value={createNotificationIndicatorsStore(indicatorsOf(byChat))}
      >
        <EpicSessionContext.Provider value={session}>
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
    const { cloudSummary } = await import("./chat-tree-row-fixtures");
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
    act(() => {
      useChatTreeViewStore.getState().pickBot(TAB_ID, null);
    });
    expect(mountedChatIds()).toContain("botB");
    bringToFront("a2");
    expect(mountedChatIds()).toContain("botB");
    bringToFront("b1");
    expect(mountedChatIds()).toEqual(["b1"]);
  });

  it("shows every bot when the picked bot is no longer in the task", () => {
    mount(CHATS, {});
    act(() => {
      useChatTreeViewStore.getState().pickBot(TAB_ID, "gone");
    });
    expect(mountedChatIds()).toContain("botA");
    expect(mountedChatIds()).toContain("botB");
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
    const { cloudSummary } = await import("./chat-tree-row-fixtures");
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
  it("switches Working off for a chat it hides", async () => {
    mount(CHATS, {});
    setWorking(["a1"]);
    await userEvent.click(screen.getByTestId("chat-tree-working"));
    expect(mountedChatIds()).not.toContain("b1");
    act(() => {
      requestSidebarNodeReveal(TAB_ID, "b1");
    });
    await waitFor(() => {
      expect(mountedChatIds()).toContain("b1");
    });
    expect(useChatTreeViewStore.getState().viewByTabId[TAB_ID].working).toBe(
      false,
    );
  });

  it("shows every bot for a chat of another bot", async () => {
    mount(CHATS, {});
    bringToFront("a1");
    expect(mountedChatIds()).not.toContain("b1");
    act(() => {
      requestSidebarNodeReveal(TAB_ID, "b1");
    });
    await waitFor(() => {
      expect(mountedChatIds()).toContain("b1");
    });
  });

  it("shows every bot for the picked bot itself, which draws no row", async () => {
    mount(CHATS, {});
    bringToFront("a1");
    expect(mountedChatIds()).not.toContain("botA");
    act(() => {
      requestSidebarNodeReveal(TAB_ID, "botA");
    });
    await waitFor(() => {
      expect(mountedChatIds()).toContain("botA");
    });
  });
});

describe("where the filter bar shows", () => {
  it("shows under a drawer-style surface that owns no query", () => {
    mount(CHATS, {}, surfaceOf(null));
    expect(screen.getByTestId("chat-tree-filter-bar")).toBeTruthy();
    expect(screen.getByTestId("chat-tree-bot-picker")).toBeTruthy();
  });

  it("is absent under a surface that owns a query, and the tree is unfiltered", () => {
    mount(CHATS, {}, surfaceOf(""));
    expect(screen.queryByTestId("chat-tree-filter-bar")).toBeNull();
    bringToFront("a1");
    expect(mountedChatIds()).toContain("botB");
  });
});
