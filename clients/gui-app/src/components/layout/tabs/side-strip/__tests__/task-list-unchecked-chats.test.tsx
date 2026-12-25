import { Profiler, StrictMode, type ReactNode } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TestRouterProvider } from "@/__tests__/with-test-router";
import { NotificationFeedModeContext } from "@/lib/notifications/notification-feed-mode-context";
import type { HeaderTab } from "@/stores/tabs/types";
import type { HeaderStripItem } from "@/stores/tabs/use-header-tabs";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useActiveEpicId } from "@/stores/epics/canvas/canvas-selectors";
import { useTabsStore } from "@/stores/tabs/store";
import { tabItemId } from "@/stores/tabs/layout";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { EMPTY_PROJECTED_SLICES } from "@/stores/epics/open-epic/types";
import {
  EMPTY_CHAT_MIGRATION_SLICE,
  type ChatMigrationResult,
} from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityStateForTests,
} from "@/stores/agent-activity-store";
import { TaskList } from "../task-list";
import { HEADER_STRIP_SCROLL_TEST_ID } from "../../header-strip-geometry";
import type { TabStripController } from "../../tab-strip-controller";
import { cloudRow, HANDLERS } from "./strip-sections-fixture";
import { chatProjection, coolAllEpics, warmEpic } from "./warm-epic-fixture";

const counts = vi.hoisted(() => new Map<string, { needsYou: number | null }>());
const queryClient = new QueryClient();
const headerItems = vi.hoisted(() => ({ items: [] as HeaderStripItem[] }));

// The list asks which computer a new task starts on; the real hook needs the
// runner host and readiness providers.
vi.mock("@/hooks/host/use-new-bot-host", async () =>
  (
    await import("@/hooks/host/__tests__/new-task-host-seams")
  ).newBotHostModule(),
);
vi.mock("../task-list-tab-item", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../task-list-tab-item")>();
  return {
    ...actual,
    TaskListTabItem: (props: Parameters<typeof actual.TaskListTabItem>[0]) => {
      counts.set(props.row.id, {
        needsYou: props.needsYouCount,
      });
      return <actual.TaskListTabItem {...props} />;
    },
  };
});

vi.mock("@/hooks/epics/use-cloud-epic-tasks-query", () => ({
  useCloudEpicTasksQuery: () => ({
    tasks: [],
    currentUserId: null,
    hostId: null,
  }),
}));
vi.mock("@/hooks/epic/use-epic-list-pinned-query", () => ({
  useEpicListPinned: () => ({ data: undefined }),
  useEpicListPinnedPeerId: () => null,
}));
vi.mock("@/hooks/epic/use-epic-reorder-pinned-mutation", () => ({
  useEpicReorderPinned: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock(
  "@/hooks/epic/use-epic-set-pinned-mutation",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/epic/use-epic-set-pinned-mutation")
    >()),
    useEpicSetPinned: () => ({ mutate: vi.fn() }),
  }),
);
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => ({ getActiveHostId: () => null }),
}));

vi.mock("@/stores/tabs/use-header-tabs", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/stores/tabs/use-header-tabs")>();
  return { ...actual, useHeaderStripItems: () => headerItems.items };
});

vi.mock("../use-task-list-environments", async () => {
  const { taskListEnvironments } = await import("../task-list-grouping");
  const environments = taskListEnvironments([], []);
  return {
    useTaskListEnvironments: () => environments,
    useTaskListEnvironmentsRead: () => ({ environments, answered: true }),
  };
});

vi.mock("../host-local-tasks-probe", () => ({
  HostLocalTasksProbes: () => null,
}));

function epicTab(epicId: string): Extract<HeaderTab, { kind: "epic" }> {
  return {
    kind: "epic",
    id: `tab-${epicId}`,
    epicId,
    hostId: "host-a",
    route: `/epics/${epicId}`,
    name: epicId,
    icon: null,
    canClose: true,
    canDuplicate: true,
    canOpenInNewWindow: true,
  };
}

const TABS = [epicTab("task-a"), epicTab("task-b")];
const ITEMS = TABS.map((tab) => ({
  kind: "tab" as const,
  id: tabItemId({ kind: "epic", id: tab.epicId }),
  ref: { kind: "epic" as const, id: tab.epicId },
}));
const CHAT_ID = "chat-approval-b";

const UNCHECKED_RESULT: ChatMigrationResult = {
  runId: 1,
  quiet: false,
  outcome: "done",
  reason: null,
  kindlessAreUpdating: false,
  chatCreateReadiness: "ready",
  uncheckedChatIds: [
    { chatId: CHAT_ID, ownerUserId: "owner-b", reason: "no-evidence" },
  ],
  setAsideChatIds: [],
  counts: { labelled: 0, unchecked: 1, setAside: 0, waiting: 0 },
};

function controller(): TabStripController {
  const itemIds = ITEMS.map((item) => item.id);
  return {
    ...HANDLERS,
    headerItemIds: itemIds,
    layoutItems: ITEMS,
    tabs: TABS,
    activeItemId: itemIds[0] ?? null,
    homeTabDrawn: false,
    homeIsActive: false,
    tracy: null,
    tracyItemIds: new Set(),
    isEmptyLanding: false,
    dropIndicatorIndex: null,
    dragSourceItemId: null,
    offsets: new Map(),
    indicators: {
      epicIds: [],
      indicators: { epics: {}, chats: {} },
      chatEpicIds: {},
      chatScopes: [],
    },
    onNewTab: vi.fn(),
    onHomeTab: vi.fn(),
    dialogs: null,
  };
}

function TaskListMount(props: { readonly onRender: () => void }): ReactNode {
  const selectedEpicId = useActiveEpicId();
  return (
    <>
      <span data-testid="selected-epic">{selectedEpicId}</span>
      <TestRouterProvider>
        <QueryClientProvider client={queryClient}>
          <NotificationFeedModeContext.Provider value="cloud">
            <StrictMode>
              <Profiler id="task-list" onRender={props.onRender}>
                <TaskList controller={controller()} edge="left" />
              </Profiler>
            </StrictMode>
          </NotificationFeedModeContext.Provider>
        </QueryClientProvider>
      </TestRouterProvider>
    </>
  );
}

function setOpenTabs(): void {
  for (const tab of TABS) {
    useEpicCanvasStore
      .getState()
      .seedEpic(tab.epicId, { tabId: tab.id, name: tab.epicId }, []);
  }
  useEpicCanvasStore.setState({ activeTabId: "tab-task-a" });
  headerItems.items = TABS.map((tab) => ({
    kind: "tab",
    id: tabItemId({ kind: "epic", id: tab.epicId }),
    tab,
  }));
  useTabsStore.setState({
    version: 2,
    items: ITEMS,
    activeItemId: ITEMS[0]?.id ?? null,
    stripOrder: TABS.map((tab) => ({ kind: "epic", id: tab.epicId })),
    systemTabs: { history: null, settings: null },
  });
}

function storeOf(epicId: string) {
  const handle = __getOpenEpicRegistryForTests().peek(epicId);
  if (handle === null) throw new Error(`${epicId} is not open`);
  return handle.store;
}

beforeEach(() => {
  counts.clear();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  __resetAgentActivityStoreForTests();
  setOpenTabs();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  queryClient.clear();
  useCloudNotificationsStore.getState().reset();
  coolAllEpics();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  __resetAgentActivityStoreForTests();
});

describe("TaskList unchecked chat regressions", () => {
  it("renders stably when two open tasks share empty chats and one has an artifact", async () => {
    warmEpic("task-a", []);
    warmEpic("task-b", []);
    const sharedChats = EMPTY_PROJECTED_SLICES.chats;
    storeOf("task-a").setState({ chats: sharedChats });
    storeOf("task-b").setState({
      chats: sharedChats,
      artifacts: {
        ...EMPTY_PROJECTED_SLICES.artifacts,
        allIds: ["artifact-b"],
      },
    });
    const onRender = vi.fn();
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    render(<TaskListMount onRender={onRender} />);
    await screen.findByTestId(HEADER_STRIP_SCROLL_TEST_ID);
    expect(screen.getByTestId("selected-epic").textContent).toBe("task-a");
    act(() => {
      storeOf("task-a").setState({
        chats: { ...sharedChats, byId: sharedChats.byId },
      });
    });

    expect(counts.has("task-a")).toBe(true);
    expect(counts.has("task-b")).toBe(true);
    expect(onRender.mock.calls.length).toBeGreaterThan(1);
    expect(onRender.mock.calls.length).toBeLessThan(20);
    expect(consoleError.mock.calls.flat().join(" ")).not.toMatch(
      /Maximum update depth|getSnapshot should be cached/i,
    );
  });

  it("updates an unselected task's counts as migration results and chat records arrive", async () => {
    const chat = chatProjection(CHAT_ID, {
      parentId: "elsewhere",
    });
    warmEpic("task-a", []);
    warmEpic("task-b", [chat]);
    const task = storeOf("task-b");
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [
        cloudRow({
          entryId: "approval-b",
          at: 1000,
          epicId: "task-b",
          entry: { kind: "approval.requested", agentTitle: chat.title },
        }),
      ],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
      version: 1,
    });
    __setAgentActivityStateForTests(
      { "task-b": { working: [CHAT_ID], turn: [CHAT_ID] } },
      "local",
      "connected",
    );
    render(<TaskListMount onRender={vi.fn()} />);
    await screen.findByTestId(HEADER_STRIP_SCROLL_TEST_ID);

    expect(counts.get("task-b")).toEqual({ needsYou: 0 });

    act(() => {
      task.setState({
        chatMigration: {
          ...EMPTY_CHAT_MIGRATION_SLICE,
          result: UNCHECKED_RESULT,
        },
      });
    });

    expect(counts.get("task-b")).toEqual({ needsYou: 1 });

    act(() => {
      task.setState({ chatMigration: EMPTY_CHAT_MIGRATION_SLICE });
    });

    expect(counts.get("task-b")).toEqual({ needsYou: 0 });

    act(() => {
      task.setState((state) => ({
        chats: {
          ...state.chats,
          byId: {
            ...state.chats.byId,
            [CHAT_ID]: { ...chat, chatKind: "bot" },
          },
        },
      }));
    });

    expect(counts.get("task-b")).toEqual({ needsYou: 1 });
  });
});
