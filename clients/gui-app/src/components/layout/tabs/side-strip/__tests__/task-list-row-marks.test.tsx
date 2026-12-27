import { StrictMode, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TestRouterProvider } from "@/__tests__/with-test-router";
import type { ListTaskLight } from "@traycer/protocol/host/epic/unary-schemas";
import type { HostNotificationsIndicatorStateResponse } from "@traycer/protocol/host/notifications/contracts";
import { useHeaderTabIndicators } from "../../header-tab-presentation";
import { TabStripIndicatorScope } from "../../tab-strip-indicator-scope";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import type { SurfaceNotificationIndicators } from "@/stores/notifications/notification-indicator-state";
import { NotificationFeedModeContext } from "@/lib/notifications/notification-feed-mode-context";
import type { HeaderTab } from "@/stores/tabs/types";
import type { HeaderStripItem } from "@/stores/tabs/use-header-tabs";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";
import { useLayoutStore } from "@/stores/layout/layout-store";
import type { HighlightUnread } from "@/lib/layout/layout-arrangement";
import { UNREAD_NAME_CLASS } from "../side-strip-tokens";
import { tabItemId } from "@/stores/tabs/layout";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { selectCloudNotificationIndicators } from "@/stores/notifications/notification-indicator-state";
import { botServiceEntry } from "@/stores/notifications/__tests__/bot-service-row-fixture";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityStateForTests,
} from "@/stores/agent-activity-store";
import { TaskListInDrawerContext } from "../task-list-in-drawer";
import { TaskList } from "../task-list";
import { HEADER_STRIP_SCROLL_TEST_ID } from "../../header-strip-geometry";
import type { TabStripController } from "../../tab-strip-controller";
import { cloudRow, HANDLERS } from "./strip-sections-fixture";
import { chatProjection, coolAllEpics, warmEpic } from "./warm-epic-fixture";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/**
 * What a Tasks-list row shows of its task, through the real list: the agent
 * meter, the needs-you ping and the Failed ping together, in that order;
 * the time only when none shows. The selected row is `task-sel`, the other
 * `task-oth`.
 */

const queryClient = new QueryClient();
const headerItems = vi.hoisted(() => ({ items: [] as HeaderStripItem[] }));

/** The cloud listing the list reads: empty unless a case lists a task's time. */
const listing = vi.hoisted(() => ({ tasks: [] as unknown[] }));

// The list asks which computer a new task starts on; the real hook needs the
// runner host and readiness providers.
vi.mock("@/hooks/host/use-new-bot-host", async () =>
  (
    await import("@/hooks/host/__tests__/new-task-host-seams")
  ).newBotHostModule(),
);
vi.mock("@/hooks/epics/use-cloud-epic-tasks-query", () => ({
  useCloudEpicTasksQuery: () => ({
    tasks: listing.tasks,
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
// The closed task's hover card has no computer to fetch chat records from.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

/**
 * The tab strip's own answer about its task tabs, as the strip's indicator
 * batch builds it: read by `useHeaderTabIndicators`.
 */
const tabIndicators = vi.hoisted(() => ({
  failedEpics: [] as string[],
  /** Tasks with an unread message, by whether it is worth reading. */
  unreadMessages: {} as Record<string, boolean>,
  /** Read the tab's answer off the cloud rows, as the cloud mode builds it. */
  fromCloudRows: false,
  read: null as null | (() => unknown),
}));

vi.mock(
  "@/hooks/notifications/use-notification-indicators-query",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/notifications/use-notification-indicators-query")
    >()),
    useNotificationIndicators: () => tabIndicators.read?.(),
  }),
);

/**
 * The hosts' indicator answers, in place of the RPC: what each host says
 * about its chats, whether it has answered, and every (host, chats) batch the
 * list asked for, which is what would have been fetched.
 */
const fleet = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state = {
    answers: new Map<string, unknown>(),
    pending: new Set<string>(),
    asked: new Set<string>(),
    version: 0,
  };
  return {
    state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    changed: () => {
      state.version += 1;
      for (const listener of listeners) listener();
    },
  };
});

vi.mock("@/hooks/notifications/use-fleet-notification-indicators", async () => {
  const { useSyncExternalStore } = await import("react");
  const empty = { epics: {}, chats: {}, complete: true };
  return {
    useFleetNotificationIndicators: (input: {
      readonly scopes: ReadonlyArray<{
        readonly hostId: string;
        readonly chatIds: ReadonlyArray<string>;
      }>;
      readonly unaskedHostIds: ReadonlySet<string>;
    }) => {
      useSyncExternalStore(
        fleet.subscribe,
        () => fleet.state.version,
        () => fleet.state.version,
      );
      return input.scopes.map((scope) => {
        const asked = !input.unaskedHostIds.has(scope.hostId);
        if (asked && scope.chatIds.length > 0) {
          fleet.state.asked.add(
            `${scope.hostId}|${[...scope.chatIds].sort().join(",")}`,
          );
        }
        const pending = fleet.state.pending.has(scope.hostId);
        return {
          hostId: scope.hostId,
          chatIds: scope.chatIds,
          dead: false,
          reachable: true,
          asked,
          data: fleet.state.answers.get(scope.hostId) ?? empty,
          hasAnswer: !pending,
          isPending: pending,
          error: null,
        };
      });
    },
  };
});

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

const SELECTED = "task-sel";
const OTHER = "task-oth";
const HOST = "host-a";

function epicTab(epicId: string): Extract<HeaderTab, { kind: "epic" }> {
  return {
    kind: "epic",
    id: `tab-${epicId}`,
    epicId,
    hostId: HOST,
    route: `/epics/${epicId}`,
    name: epicId,
    icon: null,
    canClose: true,
    canDuplicate: true,
    canOpenInNewWindow: true,
  };
}

function draftTab(id: string): HeaderTab {
  return {
    kind: "draft",
    id,
    route: `/drafts/${id}`,
    name: "Draft",
    icon: null,
    canDuplicate: false,
    canOpenInNewWindow: false,
  };
}

/** The strip's tabs, in order; `seedTabs` replaces them. */
let TABS: ReadonlyArray<HeaderTab> = [];
interface StripEntry {
  readonly kind: "tab";
  readonly id: string;
  readonly ref: { readonly kind: "epic" | "draft"; readonly id: string };
}
let ITEMS: ReadonlyArray<StripEntry> = [];

function seedTabs(tabs: ReadonlyArray<HeaderTab>): void {
  TABS = tabs;
  ITEMS = tabs.flatMap((tab): ReadonlyArray<StripEntry> => {
    if (tab.kind === "epic") {
      const ref = { kind: "epic" as const, id: tab.epicId };
      return [{ kind: "tab" as const, id: tabItemId(ref), ref }];
    }
    if (tab.kind === "draft") {
      const ref = { kind: "draft" as const, id: tab.id };
      return [{ kind: "tab" as const, id: tabItemId(ref), ref }];
    }
    return [];
  });
  for (const tab of tabs) {
    if (tab.kind !== "epic") continue;
    useEpicCanvasStore
      .getState()
      .seedEpic(tab.epicId, { tabId: tab.id, name: tab.epicId }, []);
  }
  useEpicCanvasStore.setState({ activeTabId: `tab-${SELECTED}` });
  headerItems.items = tabs.map((tab) => ({
    kind: "tab",
    id:
      ITEMS.find(
        (item) => item.ref.id === (tab.kind === "epic" ? tab.epicId : tab.id),
      )?.id ?? tab.id,
    tab,
  }));
  useTabsStore.setState({
    version: 2,
    items: ITEMS,
    activeItemId: ITEMS[0]?.id ?? null,
    stripOrder: ITEMS.map((item) => item.ref),
    systemTabs: { history: null, settings: null },
  });
}

function controller(): TabStripController {
  const itemIds = ITEMS.map((item) => item.id);
  return {
    ...HANDLERS,
    headerItemIds: itemIds,
    layoutItems: ITEMS,
    tabs: TABS,
    activeItemId: itemIds[0] ?? null,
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
    dialogs: null,
  };
}

/** Test-only drawer form of the task list; production uses a separate phone drawer. */
const mountedIn = { drawer: false };
/** The notification feed mode the list reads in. */
const feed: { mode: "cloud" | "local" } = { mode: "cloud" };

const FLAGS = {
  unreadFailure: false,
  pendingApproval: false,
  pendingInterview: false,
  pendingFork: false,
  unreadDone: false,
  unreadCount: null,
  unreadWorthReading: false,
};

/** The tab strip's answer, kept stable while its inputs are the same. */
let tabAnswer: { key: string; value: SurfaceNotificationIndicators } = {
  key: "",
  value: { epics: {}, chats: {} },
};
tabIndicators.read = () => {
  const { rows } = useCloudNotificationsStore.getState();
  const key = JSON.stringify([
    tabIndicators.fromCloudRows,
    tabIndicators.failedEpics,
    tabIndicators.unreadMessages,
    Object.keys(rows),
  ]);
  if (key !== tabAnswer.key) {
    tabAnswer = {
      key,
      value: tabIndicators.fromCloudRows
        ? selectCloudNotificationIndicators(
            rows,
            TABS.flatMap((tab) => (tab.kind === "epic" ? [tab.epicId] : [])),
            Object.values(rows).flatMap((row) =>
              row?.entry.chatId ? [row.entry.chatId] : [],
            ),
          )
        : {
            epics: {
              ...Object.fromEntries(
                tabIndicators.failedEpics.map((id) => [
                  id,
                  { ...FLAGS, unreadFailure: true },
                ]),
              ),
              ...Object.fromEntries(
                Object.entries(tabIndicators.unreadMessages).map(
                  ([id, unreadWorthReading]) => [
                    id,
                    { ...FLAGS, unreadDone: true, unreadWorthReading },
                  ],
                ),
              ),
            },
            chats: {},
          },
    };
  }
  return tabAnswer.value;
};

/** The strip's own indicator scope, built from the live sessions as the strip builds it. */
function StripScope(props: { readonly children: ReactNode }): ReactNode {
  const indicators = useHeaderTabIndicators(TABS);
  return (
    <TabStripIndicatorScope indicators={indicators}>
      {props.children}
    </TabStripIndicatorScope>
  );
}

function Mount(): ReactNode {
  return (
    <TestRouterProvider>
      <QueryClientProvider client={queryClient}>
        <NotificationFeedModeContext.Provider value={feed.mode}>
          <StripScope>
            <StrictMode>
              <TaskListInDrawerContext value={mountedIn.drawer}>
                <TaskList controller={controller()} edge="left" />
              </TaskListInDrawerContext>
            </StrictMode>
          </StripScope>
        </NotificationFeedModeContext.Provider>
      </QueryClientProvider>
    </TestRouterProvider>
  );
}

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  __resetAgentActivityStoreForTests();
  seedTabs([epicTab(SELECTED), epicTab(OTHER)]);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  queryClient.clear();
  useCloudNotificationsStore.getState().reset();
  tabIndicators.failedEpics = [];
  tabIndicators.unreadMessages = {};
  useLayoutStore.setState(useLayoutStore.getInitialState(), true);
  tabIndicators.fromCloudRows = false;
  mountedIn.drawer = false;
  feed.mode = "cloud";
  listing.tasks = [];
  fleet.state.answers.clear();
  fleet.state.pending.clear();
  fleet.state.asked.clear();
  coolAllEpics();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  __resetAgentActivityStoreForTests();
});

/** One task's fixture: which agents run, and whether anyone waits or failed. */
interface Scene {
  readonly task: string;
  /** Agents in a turn, then in the background, by chat id. */
  readonly turn: ReadonlyArray<string>;
  readonly background: ReadonlyArray<string>;
  readonly needsYou: boolean;
  readonly failed: boolean;
  /** A task with a live session in this window reads its chats one by one. */
  readonly session: boolean;
  /** Chat ids that are workers under the bot `bot`. */
  readonly workers: ReadonlyArray<string>;
  /** Chat ids that are threads of the bot `bot`. */
  readonly threads: ReadonlyArray<string>;
  /** The failure's chat id, when it is not the bot `chat-fail`. */
  readonly failedChat: string | null;
  /** Further chats of the task, as its projection holds them. */
  readonly extraChats: ReadonlyArray<ChatProjection>;
  /** Whether the session's chat list is complete, as the host's list says. */
  readonly listed: boolean;
}

const NOTHING: Scene = {
  task: OTHER,
  turn: [],
  background: [],
  needsYou: false,
  failed: false,
  session: true,
  workers: [],
  threads: [],
  failedChat: null,
  extraChats: [],
  listed: true,
};

/** Says whether a registered session's chat list is complete. */
function setListed(task: string, listed: boolean): void {
  const handle = __getOpenEpicRegistryForTests().peek(task);
  if (handle === null) throw new Error(`${task} has no session`);
  act(() => {
    handle.store.setState({ chatRecordListAuthoritative: listed });
  });
}

const ASK_CHAT = "chat-ask";
const FAIL_CHAT = "chat-fail";

function stage(scenes: ReadonlyArray<Scene>): void {
  const working: Record<string, { working: string[]; turn: string[] }> = {};
  for (const scene of scenes) {
    working[scene.task] = {
      working: [...scene.turn, ...scene.background],
      turn: [...scene.turn],
    };
    if (scene.session) {
      warmEpic(scene.task, [
        chatProjection("bot", {
          title: "Bot",
          chatKind: "bot",
          hostId: HOST,
          updatedAt: 5,
        }),
        chatProjection(ASK_CHAT, {
          title: "Asks",
          chatKind: "bot",
          hostId: HOST,
          updatedAt: 4,
        }),
        chatProjection(FAIL_CHAT, {
          title: "Fails",
          chatKind: "bot",
          hostId: HOST,
          updatedAt: 3,
        }),
        ...scene.extraChats,
        ...scene.threads.map((id) =>
          chatProjection(id, {
            title: id,
            chatKind: "thread",
            threadOf: "bot",
            hostId: HOST,
            updatedAt: 2,
          }),
        ),
        ...scene.workers.map((id) =>
          chatProjection(id, {
            title: id,
            chatKind: "agent",
            parentId: "bot",
            hostId: HOST,
            updatedAt: 2,
          }),
        ),
      ]);
      setListed(scene.task, scene.listed);
    }
  }
  __setAgentActivityStateForTests(working, "local", "connected");
  tabIndicators.failedEpics = scenes
    .filter((scene) => scene.failed)
    .map((scene) => scene.task);
  const rows = scenes.flatMap((scene) => [
    ...(scene.needsYou
      ? [
          cloudRow({
            entryId: "ask",
            at: 1000,
            epicId: scene.task,
            entry: { kind: "approval.requested", agentTitle: "Asks" },
          }),
        ]
      : []),
    ...(scene.failed
      ? [
          cloudRow({
            entryId: scene.failedChat?.replace(/^chat-/, "") ?? "fail",
            at: 900,
            epicId: scene.task,
            entry: { kind: "agent.stopped", failed: true },
          }),
        ]
      : []),
  ]);
  useCloudNotificationsStore.getState().applySnapshot({
    rows,
    summary: {
      totalCount: rows.length,
      unreadCount: rows.length,
      attentionCount: rows.length,
    },
    version: 1,
  });
  // The cloud feed is live, so the hosts' answers count as fresh.
  act(() => {
    useCloudNotificationsStore.setState({ connectionState: "connected" });
  });
}

async function rowOf(task: string): Promise<HTMLElement> {
  render(<Mount />);
  await screen.findByTestId(HEADER_STRIP_SCROLL_TEST_ID);
  const row = document.querySelector<HTMLElement>(
    `[data-task-list-row="${task}"]`,
  );
  if (row === null) throw new Error(`no row for ${task}`);
  return row;
}

/** The marks a row shows, left to right, by what each is. */
function marksOf(row: HTMLElement): ReadonlyArray<string> {
  const found: string[] = [];
  const walker = document.createTreeWalker(row, NodeFilter.SHOW_ELEMENT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (!(node instanceof HTMLElement)) continue;
    const id = node.dataset["testid"];
    if (id === "side-tab-meter") found.push("meter");
    if (id === "task-row-needs-you-ping") found.push("needs-you");
    if (id === "task-row-failed-ping") {
      found.push("failed");
    }
  }
  return found;
}

function ping(row: HTMLElement, testId: string): HTMLElement | null {
  return row.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
}

function pingWords(element: HTMLElement): string {
  return element.querySelector<HTMLElement>(".sr-only")?.textContent ?? "";
}

function pips(row: HTMLElement): ReadonlyArray<string | undefined> {
  return [...row.querySelectorAll<HTMLElement>("[data-pip]")].map(
    (pip) => pip.dataset["pip"],
  );
}

const AGENTS = {
  none: { turn: [], background: [] },
  turn: { turn: ["bot"], background: [] },
  background: { turn: [], background: ["bot"] },
  both: { turn: ["bot"], background: ["w1"] },
  many: {
    turn: ["bot", "w1", "w2"],
    background: ["w3", "w4"],
  },
} as const;

describe("a row's marks, all together", () => {
  const meters = Object.keys(AGENTS) as ReadonlyArray<keyof typeof AGENTS>;
  const cases = meters.flatMap((meter) =>
    [false, true].flatMap((needsYou) =>
      [false, true].map((failed) => ({ meter, needsYou, failed })),
    ),
  );

  it.each(cases)(
    "shows meter $meter, needs you $needsYou, failed $failed in that order, or the time with none",
    async ({ meter, needsYou, failed }) => {
      stage([
        {
          ...NOTHING,
          task: OTHER,
          ...AGENTS[meter],
          workers: ["w1", "w2", "w3", "w4"],
          needsYou,
          failed,
        },
      ]);
      const row = await rowOf(OTHER);

      const expected = [
        ...(meter === "none" ? [] : ["meter"]),
        ...(needsYou ? ["needs-you"] : []),
        ...(failed ? ["failed"] : []),
      ];
      expect(marksOf(row)).toEqual(expected);
      expect(within(row).queryByText("draft")).toBeNull();
      if (expected.length > 0) {
        expect(row.textContent).not.toMatch(/\bnow\b|\d+[smhd]\b/);
      }
    },
  );

  it("keeps the meter at four dots and counts the rest", async () => {
    stage([
      {
        ...NOTHING,
        ...AGENTS.many,
        workers: ["w1", "w2", "w3", "w4"],
      },
    ]);
    const row = await rowOf(OTHER);

    expect(pips(row)).toHaveLength(4);
    expect(within(row).getByTestId("side-tab-meter-more").textContent).toBe(
      "+1",
    );
  });

  it("draws turn dots first, then background dots", async () => {
    stage([
      {
        ...NOTHING,
        turn: ["w2", "w1"],
        background: ["bot"],
        workers: ["w1", "w2"],
      },
    ]);
    const row = await rowOf(OTHER);

    expect(pips(row)).toEqual(["turn", "turn", "background"]);
    expect(within(row).getByRole("img").getAttribute("aria-label")).toBe(
      "2 running, 1 background",
    );
  });

  it("adds a filled dot for a worker in a turn, and no worker count", async () => {
    stage([
      {
        ...NOTHING,
        task: SELECTED,
        turn: ["bot", "w1"],
        background: [],
        workers: ["w1"],
      },
    ]);
    const row = await rowOf(SELECTED);

    expect(pips(row)).toEqual(["turn", "turn"]);
    expect(row.textContent).not.toMatch(/worker/i);
  });
});

describe("the selected row", () => {
  it("says how many conversations need the person, beside the meter", async () => {
    stage([
      {
        ...NOTHING,
        task: SELECTED,
        turn: ["bot"],
        needsYou: true,
        failed: true,
        workers: [],
      },
    ]);
    const row = await rowOf(SELECTED);

    expect(marksOf(row)).toEqual(["meter", "needs-you", "failed"]);
    expect(
      within(row)
        .getByTestId("task-row-needs-you-ping")
        .querySelector(".sr-only")?.textContent,
    ).toBe("1 needs you");
    expect(row.textContent).not.toMatch(/worker|Working/);
  });

  it.each([
    { count: 1, visible: "1", words: "1 needs you" },
    { count: 3, visible: "3", words: "3 need you" },
    { count: 12, visible: "9+", words: "12 need you" },
  ])(
    "shows the needs-you ping for $count waiting conversations",
    async ({ count, visible, words }) => {
      stage([{ ...NOTHING, task: SELECTED, session: false }]);
      useCloudNotificationsStore.getState().applySnapshot({
        rows: Array.from({ length: count }, (_, index) =>
          cloudRow({
            entryId: `approval-${String(index)}`,
            at: 1000 - index,
            epicId: SELECTED,
            entry: { kind: "approval.requested", agentTitle: "Asks" },
          }),
        ),
        summary: {
          totalCount: count,
          unreadCount: count,
          attentionCount: count,
        },
        version: 2,
      });
      const row = await rowOf(SELECTED);
      const needs = ping(row, "task-row-needs-you-ping");

      expect(needs?.dataset["pingCount"]).toBe(String(count));
      expect(needs?.querySelector("[aria-hidden]")?.textContent).toBe(visible);
      expect(needs === null ? "" : pingWords(needs)).toBe(words);
      expect(marksOf(row)).toEqual(["needs-you"]);
    },
  );

  it("shows its idle line only when none of the marks shows", async () => {
    stage([{ ...NOTHING, task: SELECTED }]);
    const row = await rowOf(SELECTED);

    expect(marksOf(row)).toEqual([]);
    expect(ping(row, "task-row-needs-you-ping")).toBeNull();
    expect(ping(row, "task-row-failed-ping")).toBeNull();
    expect(row.textContent).toMatch(/Idle/);
  });
});

describe("the task row's card counts", () => {
  it.each([
    {
      label: "needs-you only",
      needsYou: true,
      failed: false,
      words: "1 needs you",
    },
    { label: "failed only", needsYou: false, failed: true, words: "Failed" },
    {
      label: "both states",
      needsYou: true,
      failed: true,
      words: "1 needs you·Failed",
    },
  ])(
    "shows the same words as its pings for $label",
    async ({ needsYou, failed, words }) => {
      stage([{ ...NOTHING, task: OTHER, needsYou, failed, session: !failed }]);
      const row = await rowOf(OTHER);
      vi.useFakeTimers();
      fireEvent.pointerEnter(row, { pointerType: "mouse" });
      fireEvent.mouseEnter(row);
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(screen.getByTestId("task-hover-card-counts").textContent).toBe(
        words,
      );
    },
  );

  it("has no counts line when the task has neither ping", async () => {
    stage([{ ...NOTHING, task: OTHER, session: true }]);
    const row = await rowOf(OTHER);
    vi.useFakeTimers();
    fireEvent.pointerEnter(row, { pointerType: "mouse" });
    fireEvent.mouseEnter(row);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.queryByTestId("task-hover-card-counts")).toBeNull();
  });
});

describe("a failure on a row", () => {
  it("reads a failed worker of a task with a session as Failed", async () => {
    stage([
      {
        ...NOTHING,
        workers: ["chat-fail-worker"],
        failed: false,
      },
    ]);
    // The worker's own failure, as its chat's notification says it.
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [
        cloudRow({
          entryId: "fail-worker",
          at: 900,
          epicId: OTHER,
          entry: { kind: "agent.stopped", failed: true },
        }),
      ],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
      version: 2,
    });
    const row = await rowOf(OTHER);

    expect(marksOf(row)).toEqual(["failed"]);
  });

  it.each([true, false])(
    "gives the same answer with a session and without one (session %s) for a failed bot",
    async (session) => {
      stage([{ ...NOTHING, session, failed: true }]);
      const row = await rowOf(OTHER);

      expect(marksOf(row)).toEqual(["failed"]);
    },
  );

  it.each([true, false])(
    "shows no Failed for a task with nothing failed (session %s)",
    async (session) => {
      stage([{ ...NOTHING, session }]);
      const row = await rowOf(OTHER);

      expect(marksOf(row)).toEqual([]);
    },
  );
});

describe("a rule the old row had", () => {
  it("is gone: no three typing dots on a task row", async () => {
    stage([{ ...NOTHING, ...AGENTS.both, workers: ["w1"] }]);
    const row = await rowOf(OTHER);

    expect(row.querySelector(".working-dots")).toBeNull();
  });
});

describe("where the two readings of Failed differ", () => {
  it("shows no Failed for a task with a session whose tab alone reads a failure", async () => {
    // The tab's reading also counts chats that are no bot, thread or worker;
    // a task with a session reads its bots, threads and workers only.
    stage([{ ...NOTHING, session: true }]);
    tabIndicators.failedEpics = [OTHER];
    const row = await rowOf(OTHER);

    expect(marksOf(row)).toEqual([]);
  });

  it("shows a one-count Failed ping for a task with no session whose tab reads a failure", async () => {
    stage([{ ...NOTHING, session: false }]);
    tabIndicators.failedEpics = [OTHER];
    const row = await rowOf(OTHER);
    const failed = ping(row, "task-row-failed-ping");

    expect(marksOf(row)).toEqual(["failed"]);
    expect(failed?.dataset["pingCount"]).toBe("1");
    expect(failed?.querySelector("[aria-hidden]")?.textContent).toBe("1");
    expect(failed === null ? "" : pingWords(failed)).toBe("Failed");
    expect(pingWords(failed ?? row)).not.toBe("1 failed");
  });
});

describe("a failed worker no listed bot holds", () => {
  const WORKERS = [
    {
      kind: "archived",
      chat: chatProjection("chat-fail-lost", {
        title: "Lost",
        chatKind: "agent",
        parentId: "bot",
        archivedAt: 5,
        hostId: HOST,
        updatedAt: 2,
      }),
    },
    {
      kind: "under no listed bot",
      chat: chatProjection("chat-fail-lost", {
        title: "Lost",
        chatKind: "agent",
        parentId: "bot-gone",
        hostId: HOST,
        updatedAt: 2,
      }),
    },
  ] as const;

  it.each(WORKERS)(
    "lights no row of a task with a session when it is $kind",
    async ({ chat }) => {
      stage([
        {
          ...NOTHING,
          session: true,
          failed: true,
          failedChat: chat.id,
          extraChats: [chat],
        },
      ]);
      tabIndicators.fromCloudRows = true;
      const row = await rowOf(OTHER);

      expect(marksOf(row)).toEqual([]);
    },
  );

  it.each(WORKERS)(
    "lights the row of a task with no session, which has only the tab's reading, when it is $kind",
    async ({ chat }) => {
      stage([
        {
          ...NOTHING,
          session: false,
          failed: true,
          failedChat: chat.id,
        },
      ]);
      tabIndicators.fromCloudRows = true;
      const row = await rowOf(OTHER);

      expect(marksOf(row)).toEqual(["failed"]);
    },
  );
});

describe("in the task list's drawer form (not mounted in production)", () => {
  it("holds the same marks inside the card opener, which the marks describe", async () => {
    mountedIn.drawer = true;
    stage([
      {
        ...NOTHING,
        turn: ["bot"],
        background: ["w1"],
        workers: ["w1"],
        needsYou: true,
        failed: true,
      },
    ]);
    const row = await rowOf(OTHER);

    expect(marksOf(row)).toEqual(["meter", "needs-you", "failed"]);
    const opener = within(row).getByTestId("task-list-row-card-opener");
    expect(opener.getAttribute("aria-label")).toBe("Show its card");
    const marks = within(opener).getByTestId("task-row-marks");
    expect(opener.getAttribute("aria-describedby")).toBe(marks.id);
    expect(marks.id).not.toBe("");
    expect(
      pingWords(within(marks).getByTestId("task-row-needs-you-ping")),
    ).toBe("1 needs you");
    expect(pingWords(within(marks).getByTestId("task-row-failed-ping"))).toBe(
      "1 failed",
    );
    expect(pips(row)).toEqual(["turn", "background"]);
  });

  it("shows the time and no marks for a task with nothing to show", async () => {
    mountedIn.drawer = true;
    stage([{ ...NOTHING }]);
    const row = await rowOf(OTHER);

    expect(marksOf(row)).toEqual([]);
    expect(within(row).queryByTestId("task-row-marks")).toBeNull();
  });
});

describe("one unread failure, read by the task's chats and by its tab from the same cloud rows", () => {
  const CASES = [
    { kind: "bot", chat: "chat-fail", workers: [], threads: [] },
    {
      kind: "worker",
      chat: "chat-fail-worker",
      workers: ["chat-fail-worker"],
      threads: [],
    },
    {
      kind: "thread",
      chat: "chat-fail-thread",
      workers: [],
      threads: ["chat-fail-thread"],
    },
  ] as const;

  it.each(
    CASES.flatMap((one) => [
      { ...one, session: true },
      { ...one, session: false },
    ]),
  )(
    "reads a failed $kind as Failed with a session $session",
    async ({ chat, workers, threads, session }) => {
      stage([
        {
          ...NOTHING,
          session,
          failed: true,
          failedChat: chat,
          workers,
          threads,
        },
      ]);
      // The tab's answer is the cloud projection of the very rows the chats read.
      tabIndicators.fromCloudRows = true;
      const row = await rowOf(OTHER);

      expect(marksOf(row)).toEqual(["failed"]);
    },
  );

  it.each([true, false])(
    "reads a bot's post that did not go out as Failed, though read (session %s)",
    async (session) => {
      stage([{ ...NOTHING, session }]);
      const entry = botServiceEntry({
        epicId: OTHER,
        chatId: FAIL_CHAT,
        updatedAt: 900,
        stop: { cause: "post_failed", account: null },
      });
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [
          {
            entryId: entry.id,
            originHostId: HOST,
            coalesceKey: entry.id,
            entry: { ...entry, readAt: 900 },
            presentation: { epicTitle: null, chatTitle: null },
          },
        ],
        summary: { totalCount: 1, unreadCount: 0, attentionCount: 1 },
        version: 2,
      });
      tabIndicators.fromCloudRows = true;
      const row = await rowOf(OTHER);

      expect(marksOf(row)).toEqual(["failed"]);
    },
  );

  it.each([true, false])(
    "reads no failure from either when nothing failed (session %s)",
    async (session) => {
      stage([{ ...NOTHING, session }]);
      tabIndicators.fromCloudRows = true;
      const row = await rowOf(OTHER);

      expect(marksOf(row)).toEqual([]);
    },
  );
});

/** The row now in the document for a task, which a case compares across renders. */
function currentRow(task: string): HTMLElement {
  const row = document.querySelector<HTMLElement>(
    `[data-task-list-row="${task}"]`,
  );
  if (row === null) throw new Error(`no row for ${task}`);
  return row;
}

/** A host's answer: these chats have an unread failure. */
function hostAnswers(host: string, failedChats: ReadonlyArray<string>): void {
  const answer: HostNotificationsIndicatorStateResponse = {
    epics: {},
    chats: Object.fromEntries(
      failedChats.map((id) => [id, { ...FLAGS, unreadFailure: true }]),
    ),
    complete: true,
  };
  fleet.state.answers.set(host, answer);
  act(() => {
    fleet.changed();
  });
}

function bot(id: string, host: string): ChatProjection {
  return chatProjection(id, {
    title: id,
    chatKind: "bot",
    hostId: host,
    updatedAt: 5,
  });
}

function worker(id: string, parent: string, host: string): ChatProjection {
  return chatProjection(id, {
    title: id,
    chatKind: "agent",
    parentId: parent,
    hostId: host,
    updatedAt: 2,
  });
}

describe("the strip's one batch of chat indicators", () => {
  const SECOND_HOST = "host-b";

  it("asks each host once for every live chat, not once per live row", async () => {
    const ids = Array.from(
      { length: 60 },
      (_, index) => `task-${String(index).padStart(2, "0")}`,
    );
    seedTabs([epicTab(SELECTED), ...ids.map((id) => epicTab(id))]);
    const live = ids.slice(0, 5);
    for (const id of live) {
      warmEpic(id, [
        bot(`${id}-bot`, HOST),
        worker(`${id}-w`, `${id}-bot`, HOST),
      ]);
      setListed(id, true);
    }
    feed.mode = "local";

    render(<Mount />);
    await screen.findByTestId(HEADER_STRIP_SCROLL_TEST_ID);

    for (const id of live) expect(currentRow(id)).toBeTruthy();
    const asked = [...fleet.state.asked];
    // One batch for the host, naming all ten chats: not that batch again in
    // five pairs, one for each live row.
    expect(asked).toEqual([
      `${HOST}|${live
        .flatMap((id) => [`${id}-bot`, `${id}-w`])
        .sort()
        .join(",")}`,
    ]);
  });

  it("asks a worker's own host too, and a failure only that host knows lights the row", async () => {
    warmEpic(OTHER, [bot("bot", HOST), worker("worker-b", "bot", SECOND_HOST)]);
    setListed(OTHER, true);
    feed.mode = "local";
    hostAnswers(SECOND_HOST, ["worker-b"]);

    const row = await rowOf(OTHER);

    expect(marksOf(row)).toEqual(["failed"]);
    expect(
      [...fleet.state.asked].filter((batch) =>
        batch.startsWith(`${SECOND_HOST}|`),
      ),
    ).toEqual([`${SECOND_HOST}|worker-b`]);
  });
});

describe("needs-you conversation counts", () => {
  it("deduplicates a bot and worker, skips an archived bot, and counts an unplaced chat once", async () => {
    const chats = [
      chatProjection("chat-bot", { chatKind: "bot", hostId: HOST }),
      chatProjection("chat-worker", {
        chatKind: "agent",
        parentId: "chat-bot",
        hostId: HOST,
      }),
      chatProjection("chat-archived", {
        chatKind: "bot",
        archivedAt: 5,
        hostId: HOST,
      }),
    ];
    stage([{ ...NOTHING, task: OTHER, needsYou: true, extraChats: chats }]);
    const row = await rowOf(OTHER);
    const approvals = ["bot", "worker", "archived"].map((id) =>
      cloudRow({
        entryId: id,
        at: 1000,
        epicId: OTHER,
        entry: { kind: "approval.requested", agentTitle: id },
      }),
    );
    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: approvals,
        summary: {
          totalCount: approvals.length,
          unreadCount: approvals.length,
          attentionCount: approvals.length,
        },
        version: 2,
      });
    });
    const needs = ping(row, "task-row-needs-you-ping");
    expect(needs?.dataset["pingCount"]).toBe("1");

    setListed(OTHER, false);
    const withUnplaced = [
      ...approvals,
      cloudRow({
        entryId: "unplaced",
        at: 900,
        epicId: OTHER,
        entry: { kind: "approval.requested", agentTitle: "Unplaced" },
      }),
    ];
    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: withUnplaced,
        summary: {
          totalCount: withUnplaced.length,
          unreadCount: withUnplaced.length,
          attentionCount: withUnplaced.length,
        },
        version: 3,
      });
    });
    expect(needs?.dataset["pingCount"]).toBe("2");
    expect(needs?.querySelector(".sr-only")?.textContent).toBe("2 need you");
  });
});

describe("the row and card share one failure reading", () => {
  it("keeps the focused task tab mounted when its session opens", async () => {
    const row = await rowOf(OTHER);
    const tab = within(row).getByRole("tab");
    tab.focus();
    expect(document.activeElement).toBe(tab);

    warmEpic(OTHER, [bot("bot", HOST)]);
    setListed(OTHER, true);

    expect(document.activeElement).toBe(tab);
    expect(tab.isConnected).toBe(true);
  });

  it("keeps the focused task tab through a waiting request and arriving host failure", async () => {
    feed.mode = "local";
    const row = await rowOf(OTHER);
    const tab = within(row).getByRole("tab");
    tab.focus();
    expect(document.activeElement).toBe(tab);

    warmEpic(OTHER, [bot("bot", HOST)]);
    setListed(OTHER, false);
    fleet.state.pending.add(HOST);
    setListed(OTHER, true);
    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [
          cloudRow({
            entryId: "ask",
            at: 1000,
            epicId: OTHER,
            entry: { kind: "approval.requested", agentTitle: "Bot" },
          }),
        ],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
        version: 1,
      });
    });
    expect(document.activeElement).toBe(tab);
    expect(tab.isConnected).toBe(true);

    fleet.state.pending.delete(HOST);
    hostAnswers(HOST, ["bot"]);
    expect(document.activeElement).toBe(tab);
    expect(tab.isConnected).toBe(true);
  });

  it("does not drop the tab's Failed while the session, its chat list or its host's answer is still arriving, and shows the listed bot's failure once known", async () => {
    feed.mode = "local";
    tabIndicators.failedEpics = [OTHER];
    await rowOf(OTHER);
    const marks = (): ReadonlyArray<string> => {
      return marksOf(currentRow(OTHER));
    };
    expect(marks(), "no session").toEqual(["failed"]);

    warmEpic(OTHER, [bot("bot-one", HOST), bot("bot-two", HOST)]);
    setListed(OTHER, false);
    expect(marks(), "an empty session, its list not complete").toEqual([
      "failed",
    ]);

    fleet.state.pending.add(HOST);
    setListed(OTHER, true);
    act(() => {
      fleet.changed();
    });
    expect(marks(), "its list complete, its host not yet answered").toEqual([
      "failed",
    ]);
    const unsettled = ping(currentRow(OTHER), "task-row-failed-ping");
    expect(unsettled?.dataset["pingCount"]).toBe("1");
    expect(unsettled?.querySelector("[aria-hidden]")?.textContent).toBe("1");
    expect(unsettled === null ? "" : pingWords(unsettled)).toBe("Failed");

    fleet.state.pending.delete(HOST);
    hostAnswers(HOST, ["bot-one", "bot-two"]);
    expect(marks(), "its host says both listed bots failed").toEqual([
      "failed",
    ]);
    const failed = ping(currentRow(OTHER), "task-row-failed-ping");
    expect(failed?.dataset["pingCount"]).toBe("2");
    expect(failed?.querySelector("[aria-hidden]")?.textContent).toBe("2");
    expect(failed === null ? "" : pingWords(failed)).toBe("2 failed");
  });

  it("clears once the chat list and the host have settled with no failure in a chat", async () => {
    feed.mode = "local";
    tabIndicators.failedEpics = [OTHER];
    await rowOf(OTHER);
    expect(marksOf(currentRow(OTHER))).toEqual(["failed"]);

    warmEpic(OTHER, [bot("bot", HOST)]);
    setListed(OTHER, false);
    expect(marksOf(currentRow(OTHER)), "while the list is incomplete").toEqual([
      "failed",
    ]);

    setListed(OTHER, true);

    expect(
      marksOf(currentRow(OTHER)),
      "once it is complete and answered",
    ).toEqual([]);
  });

  it.each([
    {
      first: HOST,
      second: "host-b",
      firstChat: "bot",
      secondChat: "second-bot",
    },
    {
      first: "host-b",
      second: HOST,
      firstChat: "second-bot",
      secondChat: "bot",
    },
  ])(
    "keeps the row and open card in agreement as $first and $second answer",
    async ({ first, second, firstChat, secondChat }) => {
      feed.mode = "local";
      stage([
        {
          ...NOTHING,
          task: OTHER,
          extraChats: [bot("second-bot", "host-b")],
        },
      ]);
      fleet.state.pending.add(HOST);
      fleet.state.pending.add("host-b");
      const row = await rowOf(OTHER);
      vi.useFakeTimers();
      fireEvent.pointerEnter(row, { pointerType: "mouse" });
      fireEvent.mouseEnter(row);
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(screen.getByTestId("task-hover-card")).toBeTruthy();

      const expectPair = (count: string, words: string): void => {
        const current = currentRow(OTHER);
        const failed = ping(current, "task-row-failed-ping");
        expect(failed?.dataset["pingCount"]).toBe(count);
        expect(failed?.querySelector("[aria-hidden]")?.textContent).toBe(count);
        expect(failed === null ? "" : pingWords(failed)).toBe(words);
        expect(screen.getByTestId("task-hover-card-counts").textContent).toBe(
          words,
        );
      };

      fleet.state.pending.delete(first);
      hostAnswers(first, [firstChat]);
      expectPair("1", "Failed");

      fleet.state.pending.delete(second);
      hostAnswers(second, [secondChat]);
      expectPair("2", "2 failed");
    },
  );

  it("keeps the fallback failure count aligned while a session opens with the card open", async () => {
    feed.mode = "local";
    tabIndicators.failedEpics = [OTHER];
    const row = await rowOf(OTHER);
    const tab = within(row).getByRole("tab");
    tab.focus();
    vi.useFakeTimers();
    fireEvent.pointerEnter(row, { pointerType: "mouse" });
    fireEvent.mouseEnter(row);
    act(() => {
      vi.advanceTimersByTime(1000);
    });

    const expectAgreement = (): void => {
      const failed = ping(currentRow(OTHER), "task-row-failed-ping");
      expect(failed?.dataset["pingCount"]).toBe("1");
      expect(failed?.querySelector("[aria-hidden]")?.textContent).toBe("1");
      expect(failed === null ? "" : pingWords(failed)).toBe("Failed");
      expect(screen.getByTestId("task-hover-card-counts").textContent).toBe(
        "Failed",
      );
    };

    expect(screen.getByTestId("task-hover-card")).toBeTruthy();
    expectAgreement();
    warmEpic(OTHER, [bot("bot", HOST)]);
    setListed(OTHER, false);
    expectAgreement();
    expect(document.activeElement).toBe(tab);
    expect(tab.isConnected).toBe(true);
  });
});

function listedTask(id: string, updatedAt: number): ListTaskLight {
  return {
    epic: {
      light: {
        id,
        title: `Title ${id}`,
        initialUserPrompt: "",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "draft",
        createdAt: 0,
        updatedAt,
        createdBy: "user-test",
        version: "1.0.0",
      },
      permission: null,
      repos: [],
      workspaces: [],
      roomInfo: null,
    },
    pinned: false,
    home: "cloud",
  };
}

const THREE_MINUTES_AGO = (): number => Date.now() - 3 * 60_000;
const TIME = /3m$/;

describe("a task's name for an unread message", () => {
  it("is bold for a skippable one only while All updates is chosen, and for a must-read one in both", async () => {
    tabIndicators.unreadMessages = { [OTHER]: false, [SELECTED]: true };
    const skippable = await rowOf(OTHER);
    const bold = (row: HTMLElement) =>
      within(row)
        .getByTestId("task-list-row-name")
        .className.includes(UNREAD_NAME_CLASS);
    const mustRead = document.querySelector<HTMLElement>(
      `[data-task-list-row="${SELECTED}"]`,
    );
    if (mustRead === null) throw new Error(`no row for ${SELECTED}`);
    const highlight = (highlightUnread: HighlightUnread) => {
      act(() => {
        const { arrangement, setArrangement } = useLayoutStore.getState();
        setArrangement({ ...arrangement, highlightUnread });
      });
    };

    expect([bold(skippable), bold(mustRead)]).toEqual([true, true]);
    highlight("worth-reading");
    expect([bold(skippable), bold(mustRead)]).toEqual([false, true]);
    highlight("all");
    expect(bold(skippable)).toBe(true);
  });
});

describe("a row's time", () => {
  it.each([false, true])(
    "shows for a known time and no mark, goes while a mark shows and comes back when it goes (drawer %s)",
    async (drawer) => {
      mountedIn.drawer = drawer;
      listing.tasks = [listedTask(OTHER, THREE_MINUTES_AGO())];
      stage([{ ...NOTHING, session: false }]);

      const row = await rowOf(OTHER);
      expect(marksOf(row), "no mark").toEqual([]);
      expect(row.textContent, "its time").toMatch(TIME);

      act(() => {
        __setAgentActivityStateForTests(
          { [OTHER]: { working: ["agent"], turn: ["agent"] } },
          "local",
          "connected",
        );
      });
      expect(marksOf(currentRow(OTHER)), "a mark").toEqual(["meter"]);
      expect(currentRow(OTHER).textContent, "no time beside it").not.toMatch(
        TIME,
      );

      act(() => {
        __setAgentActivityStateForTests({}, "local", "connected");
      });
      expect(marksOf(currentRow(OTHER)), "no mark again").toEqual([]);
      expect(currentRow(OTHER).textContent, "its time again").toMatch(TIME);
    },
  );
});

describe("in the task list's drawer form (not mounted in production), what the card opener is described by", () => {
  it("resolves for a time, a draft and an unknown time, and is the marks for a row that has them", async () => {
    mountedIn.drawer = true;
    const UNKNOWN = "task-unknown";
    const MARKED = "task-marked";
    seedTabs([
      epicTab(SELECTED),
      epicTab(OTHER),
      epicTab(UNKNOWN),
      epicTab(MARKED),
      draftTab("draft-one"),
    ]);
    listing.tasks = [listedTask(OTHER, THREE_MINUTES_AGO())];
    __setAgentActivityStateForTests(
      { [MARKED]: { working: ["agent"], turn: ["agent"] } },
      "local",
      "connected",
    );
    render(<Mount />);
    await screen.findByTestId(HEADER_STRIP_SCROLL_TEST_ID);

    const targetOf = (row: HTMLElement): HTMLElement | null => {
      const opener = within(row).getByTestId("task-list-row-card-opener");
      const id = opener.getAttribute("aria-describedby");
      return id === null ? null : document.getElementById(id);
    };
    expect(currentRow(OTHER).textContent).toMatch(TIME);
    for (const task of [OTHER, UNKNOWN]) {
      expect(
        targetOf(currentRow(task)),
        `${task}'s description target`,
      ).not.toBeNull();
    }
    const rows = [
      ...document.querySelectorAll<HTMLElement>("[data-task-list-row]"),
    ];
    const draft = rows.find((row) => within(row).queryByText("draft") !== null);
    expect(draft, "the draft row").toBeDefined();
    if (draft !== undefined) {
      expect(targetOf(draft), "the draft's description target").not.toBeNull();
      expect(within(draft).getByText("draft", { exact: true })).toBeTruthy();
      expect(ping(draft, "task-row-needs-you-ping")).toBeNull();
      expect(ping(draft, "task-row-failed-ping")).toBeNull();
    }
    expect(targetOf(currentRow(MARKED))?.hidden).toBe(true);
  });
});
