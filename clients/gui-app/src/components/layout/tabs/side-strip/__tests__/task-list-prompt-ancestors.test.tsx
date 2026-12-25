import type { ReactNode } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { TestRouterProvider } from "@/__tests__/with-test-router";
import {
  useTaskLookups,
  useTaskSurfaceLookups,
} from "@/hooks/chats/use-task-chat-lookups";
import { CHAT_LOOKUP_PARENT_DEPTH } from "@/lib/chats/ensure-chats-held";
import { NotificationFeedModeContext } from "@/lib/notifications/notification-feed-mode-context";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  EpicSessionHostClientContext,
} from "@/lib/registries/epic-session-registry";
import { __resetAgentActivityStoreForTests } from "@/stores/agent-activity-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  useHostNotificationsStore,
  type HostNotificationFeedEntry,
} from "@/stores/notifications/host-notifications-store";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import { useTabsStore } from "@/stores/tabs/store";
import type { HeaderStripItem } from "@/stores/tabs/use-header-tabs";
import {
  createLookupHost,
  lookupFailure,
  LOOKUP_VIEWER,
  lookupRow,
  openLookupSession,
  signInLookupViewer,
  type ChatLookupRow,
  type LookupHost,
} from "@/lib/chats/__tests__/chat-lookup-fixture";
import { TaskList } from "../task-list";
import { HEADER_STRIP_SCROLL_TEST_ID } from "../../header-strip-geometry";
import type { TabStripController } from "../../tab-strip-controller";
import { epicTab, HANDLERS, tabItem } from "./strip-sections-fixture";

const counts = vi.hoisted(() => new Map<string, { needsYou: number | null }>());
const headerItems = vi.hoisted(() => ({ items: [] as HeaderStripItem[] }));

// The list asks which computer a new task starts on; the real hook needs the
// runner host and readiness providers.
vi.mock("@/hooks/host/use-new-bot-host", async () =>
  (
    await import("@/hooks/host/__tests__/new-task-host-seams")
  ).newBotHostModule(),
);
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
vi.mock("../task-list-tab-item", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../task-list-tab-item")>();
  return {
    ...actual,
    TaskListTabItem: (props: Parameters<typeof actual.TaskListTabItem>[0]) => {
      counts.set(props.row.id, { needsYou: props.needsYouCount });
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

vi.mock("@/stores/tabs/use-header-tabs", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/stores/tabs/use-header-tabs")>();
  return { ...actual, useHeaderStripItems: () => headerItems.items };
});

vi.mock("../use-task-list-environments", async () => {
  const { taskListEnvironments } = await import("../task-list-grouping");
  return {
    useTaskListEnvironmentsRead: () => ({
      environments: taskListEnvironments([], []),
      answered: true,
    }),
  };
});

vi.mock("../host-local-tasks-probe", () => ({
  HostLocalTasksProbes: () => null,
}));

/** The task `openLookupSession` opens, the one the list counts. */
const TASK = "epic-lookups";
const TAB = epicTab(TASK);
const ITEM = tabItem(TAB);

type RowFacts = Partial<ChatLookupRow>;

let session: OpenedStoreForTest;
let host: LookupHost;

function controller(): TabStripController {
  return {
    ...HANDLERS,
    headerItemIds: [ITEM.id],
    layoutItems: [ITEM],
    tabs: [TAB],
    activeItemId: ITEM.id,
    tracy: null,
    tracyItemIds: new Set(),
    homeTabDrawn: false,
    homeIsActive: false,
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

/** The task's lookups, mounted the way its tab mounts them. */
function Lookups(): ReactNode {
  useTaskSurfaceLookups(TAB.id);
  useTaskLookups(session.store);
  return null;
}

function Mount(): ReactNode {
  return (
    <QueryClientProvider client={host.queryClient}>
      <EpicSessionHostClientContext.Provider value={host.transport.client}>
        <EpicSessionContext.Provider value={session}>
          <NotificationFeedModeContext.Provider value="local">
            <Lookups />
          </NotificationFeedModeContext.Provider>
        </EpicSessionContext.Provider>
      </EpicSessionHostClientContext.Provider>
      <TestRouterProvider>
        <NotificationFeedModeContext.Provider value="local">
          <TaskList controller={controller()} edge="left" />
        </NotificationFeedModeContext.Provider>
      </TestRouterProvider>
    </QueryClientProvider>
  );
}

let known: Readonly<Record<string, RowFacts>> = {};

/** The chats the host knows, by id; an id it does not know is answered absent. */
function serve(chats: Readonly<Record<string, RowFacts>>): void {
  known = chats;
  host.answer = (ids) => ({
    kind: "rows",
    chats: ids.flatMap((id) =>
      Object.hasOwn(chats, id) ? [lookupRow(id, chats[id])] : [],
    ),
    absent: ids.filter((id) => !Object.hasOwn(chats, id)),
    notChat: [],
  });
}

/** An agent of `parentId`, as its creating host stated it. */
function agent(parentId: string): RowFacts {
  return { chatKind: "agent", parentChatId: parentId };
}

const ARCHIVED = { archived: true, archivedAt: 5 } as const;
const BOT: RowFacts = { chatKind: "bot" };

function heldIds(): readonly string[] {
  return [...session.store.getState().chats.allIds].sort();
}

/** The task's list answers with these chats, so it holds them before any prompt. */
function listed(ids: readonly string[]): void {
  act(() => {
    session.store.getState().applyChatRecords(
      ids.map((id) => lookupRow(id, known[id])),
      null,
    );
  });
  expect(heldIds()).toEqual(expect.arrayContaining([...ids]));
}

/** Opens a chat tile of the task for each id, so the task reads and holds them. */
async function hold(ids: readonly string[]): Promise<void> {
  act(() => {
    for (const id of ids) {
      useEpicCanvasStore.getState().openTileInTab(
        TAB.id,
        makeOpenableNodeRef({
          id,
          instanceId: `inst-${id}`,
          type: "chat",
          name: id,
          hostId: "host-1",
        }),
      );
    }
  });
  await waitFor(() => {
    expect(heldIds()).toEqual(expect.arrayContaining([...ids]));
  });
}

function promptEntry(chatId: string): HostNotificationFeedEntry {
  const id = `approval-${chatId}`;
  return {
    id,
    updatedAt: 10,
    readAt: null,
    kind: "approval.requested",
    sourceRef: id,
    severity: "needs_action",
    outcome: null,
    resolvedAt: null,
    epicId: TASK,
    chatId,
    payload: {
      kind: "approval",
      epicId: TASK,
      chatId,
      chatTitle: chatId,
      taskTitle: "A task",
      approvalId: id,
    },
  };
}

/** The chats `chatIds` raised an approval prompt in, still unanswered. */
function promptFrom(chatIds: readonly string[]): void {
  const entries = chatIds.map(promptEntry);
  act(() => {
    useHostNotificationsStore.getState().applySnapshot({
      attention: { entries, nextCursor: null },
      recent: { entries, nextCursor: null },
      summary: { unreadCount: entries.length, attentionCount: entries.length },
    });
  });
}

async function mountList(): Promise<void> {
  render(<Mount />);
  await screen.findByTestId(HEADER_STRIP_SCROLL_TEST_ID);
}

function needsYou(): number | null | undefined {
  return counts.get(TASK)?.needsYou;
}

beforeEach(() => {
  counts.clear();
  signInLookupViewer(LOOKUP_VIEWER);
  session = openLookupSession();
  session.store.setState({ chatRecordListAuthoritative: true });
  host = createLookupHost(17, LOOKUP_VIEWER);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useEpicCanvasStore
    .getState()
    .seedEpic(TASK, { tabId: TAB.id, name: TASK }, []);
  useEpicCanvasStore.setState({ activeTabId: TAB.id });
  headerItems.items = [{ kind: "tab", id: ITEM.id, tab: TAB }];
  useTabsStore.setState({
    version: 2,
    items: [ITEM],
    activeItemId: ITEM.id,
    stripOrder: [{ kind: "epic", id: TASK }],
    systemTabs: { history: null, settings: null },
  });
  __resetAgentActivityStoreForTests();
  useAppLocalNotificationsStore.getState().resetForTests();
  act(() => {
    __getOpenEpicRegistryForTests().acquire(TASK, () => session);
  });
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  act(() => {
    __getOpenEpicRegistryForTests().disposeAll();
  });
  promptFrom([]);
  useAppLocalNotificationsStore.getState().resetForTests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  __resetAgentActivityStoreForTests();
  session.dispose();
  host.queryClient.clear();
  resetNegotiatedManifests();
  useAuthStore.getState().setSignedOut();
});

describe("the needs-you count of a task whose prompt's chain passes an archived agent", () => {
  it("counts the prompt's bot once the archived agent between them is read", async () => {
    serve({
      w: agent("a1"),
      bot: BOT,
      a1: { ...agent("bot"), ...ARCHIVED },
    });
    await mountList();
    listed(["w", "bot"]);
    const before = host.requests.length;

    promptFrom(["w"]);

    await waitFor(() => {
      expect(needsYou()).toBe(1);
    });
    expect(host.requests.slice(before)).toEqual([["a1"]]);
  });

  it("reads on to an archived bot, which the list does not show and counts for nothing", async () => {
    serve({
      w: agent("a1"),
      a1: { ...agent("bot"), ...ARCHIVED },
      bot: { ...BOT, ...ARCHIVED },
    });
    await mountList();
    listed(["w"]);
    const before = host.requests.length;

    promptFrom(["w"]);

    await waitFor(() => {
      expect(heldIds()).toContain("bot");
    });
    expect(host.requests.slice(before)).toEqual([["a1"], ["bot"]]);
    expect(needsYou()).toBe(0);
  });

  it("does not read an agent the host answers absent again", async () => {
    serve({ w: agent("a1"), control: BOT });
    await mountList();
    listed(["w"]);
    const before = host.requests.length;

    promptFrom(["w"]);
    await waitFor(() => {
      expect(host.requests.length).toBeGreaterThan(before);
    });
    await hold(["control"]);

    expect(host.requests.slice(before)).toEqual([["a1"], ["control"]]);
    expect(needsYou()).toBe(0);
  });

  it("reads the next missing link of a chain once an earlier one is held", async () => {
    serve({
      w: agent("a1"),
      a1: { ...agent("m"), ...ARCHIVED },
      m: agent("a2"),
      a2: { ...agent("bot"), ...ARCHIVED },
      bot: BOT,
    });
    await mountList();
    listed(["w", "m", "bot"]);
    const before = host.requests.length;

    promptFrom(["w"]);

    await waitFor(() => {
      expect(needsYou()).toBe(1);
    });
    expect(host.requests.slice(before)).toEqual([["a1"], ["a2"]]);
  });

  it("reads a link only within the bound from the prompt's chat, and the parents above it no further", async () => {
    const reaches = Array.from(
      { length: CHAT_LOOKUP_PARENT_DEPTH },
      (_, i) => `q${String(i)}`,
    );
    const beyond = Array.from(
      { length: CHAT_LOOKUP_PARENT_DEPTH + 1 },
      (_, i) => `p${String(i)}`,
    );
    const chain = (ids: readonly string[], end: string) =>
      Object.fromEntries(ids.map((id, i) => [id, agent(ids[i + 1] ?? end)]));
    serve({
      ...chain(reaches, "y"),
      ...chain(beyond, "x"),
      y: { parentChatId: "z" },
      z: BOT,
      x: BOT,
      control: BOT,
    });
    await mountList();
    listed([...reaches, ...beyond]);
    const before = host.requests.length;

    promptFrom(["q0", "p0"]);

    await waitFor(() => {
      expect(heldIds()).toContain("y");
    });
    await hold(["control"]);

    expect(host.requests.slice(before)).toEqual([["y"], ["control"]]);
  });

  it("keeps counting a link's level from the prompt's chat after the list answers again", async () => {
    const reaches = Array.from(
      { length: CHAT_LOOKUP_PARENT_DEPTH },
      (_, i) => `q${String(i)}`,
    );
    serve({
      ...Object.fromEntries(
        reaches.map((id, i) => [id, agent(reaches[i + 1] ?? "y")]),
      ),
      y: { parentChatId: "z", ...ARCHIVED },
      z: BOT,
      control: BOT,
    });
    await mountList();
    listed(reaches);
    const before = host.requests.length;
    promptFrom(["q0"]);
    await waitFor(() => {
      expect(heldIds()).toContain("y");
    });

    act(() => {
      session.store
        .getState()
        .recordChatPublicationRedirectRevision(null, false, 1, null);
    });
    await hold(["control"]);

    expect(host.requests.slice(before)).toEqual([["y"], ["control"]]);
  });

  it("does not read again, once the list answers, a failed read above an archived thread the prompt has reached", async () => {
    serve({
      p: agent("t"),
      t: { chatKind: "thread", threadOf: "b", ...ARCHIVED },
      b: { ...BOT, ...ARCHIVED },
      control: BOT,
    });
    const served = host.answer;
    host.answer = (ids) => {
      if (ids.includes("b")) throw lookupFailure("RPC_ERROR");
      return served(ids);
    };
    await mountList();
    listed(["p"]);
    const first = host.requests.length;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    promptFrom(["p"]);
    await vi.waitFor(() => {
      expect(heldIds()).toContain("t");
    });
    await vi.advanceTimersByTimeAsync(31_000);
    vi.useRealTimers();

    expect(host.requests.slice(first)).toEqual([["t"], ["b"], ["b"], ["b"]]);
    const before = host.requests.length;
    act(() => {
      session.store
        .getState()
        .recordChatPublicationRedirectRevision(null, false, 1, null);
    });
    await hold(["control"]);

    expect(host.requests.slice(before)).toEqual([["control"]]);
    expect(needsYou()).toBe(0);
  });

  it("reads again, once the list answers, a failed parent a held legacy agent's role waits on", async () => {
    serve({
      p: agent("x"),
      x: { parentChatId: "y", ...ARCHIVED },
      y: { ...agent("bot"), ...ARCHIVED },
      bot: BOT,
    });
    const served = host.answer;
    let yReadable = false;
    host.answer = (ids) => {
      if (ids.includes("y") && !yReadable) throw lookupFailure("RPC_ERROR");
      return served(ids);
    };
    await mountList();
    listed(["p", "bot"]);
    const first = host.requests.length;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    promptFrom(["p"]);
    await vi.waitFor(() => {
      expect(heldIds()).toContain("x");
    });
    await vi.advanceTimersByTimeAsync(31_000);
    vi.useRealTimers();

    expect(host.requests.slice(first)).toEqual([["x"], ["y"], ["y"], ["y"]]);
    yReadable = true;
    const before = host.requests.length;
    act(() => {
      session.store
        .getState()
        .recordChatPublicationRedirectRevision(null, false, 1, null);
    });

    await waitFor(() => {
      expect(needsYou()).toBe(1);
    });
    expect(host.requests.slice(before)).toEqual([["y"]]);
  });
});
