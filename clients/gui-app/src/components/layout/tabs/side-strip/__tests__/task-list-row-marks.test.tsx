import { StrictMode, type ReactNode } from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TestRouterProvider } from "@/__tests__/with-test-router";
import {
  createNotificationIndicatorsStore,
  NotificationIndicatorsContext,
} from "@/components/notifications/notification-indicator-context";
import { NotificationFeedModeContext } from "@/lib/notifications/notification-feed-mode-context";
import type { HeaderTab } from "@/stores/tabs/types";
import type { HeaderStripItem } from "@/stores/tabs/use-header-tabs";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";
import { tabItemId } from "@/stores/tabs/layout";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { selectCloudNotificationIndicators } from "@/stores/notifications/notification-indicator-state";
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
 * meter, the Needs you label and the Failed label together, in that order;
 * the time only when none shows. The selected row is `task-sel`, the other
 * `task-oth`.
 */

const queryClient = new QueryClient();
const headerItems = vi.hoisted(() => ({ items: [] as HeaderStripItem[] }));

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
    useTaskListEnvironments: () => taskListEnvironments([], []),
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

const TABS = [epicTab(SELECTED), epicTab(OTHER)];
const ITEMS = TABS.map((tab) => ({
  kind: "tab" as const,
  id: tabItemId({ kind: "epic", id: tab.epicId }),
  ref: { kind: "epic" as const, id: tab.epicId },
}));

function controller(): TabStripController {
  const itemIds = ITEMS.map((item) => item.id);
  return {
    ...HANDLERS,
    headerItemIds: itemIds,
    layoutItems: ITEMS,
    groups: undefined,
    customizations: undefined,
    tabs: TABS,
    activeItemId: itemIds[0] ?? null,
    homeTabDrawn: false,
    homeIsActive: false,
    isEmptyLanding: false,
    dropIndicatorIndex: null,
    dropGroupId: null,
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
    onCloseGroup: vi.fn(),
    dialogs: null,
  };
}

/** The task tabs' own reading, as the strip's provider answers it. */
const tabIndicators = vi.hoisted(() => ({
  failedEpics: [] as string[],
  /** Read the tab's answer off the cloud rows, as the cloud mode builds it. */
  fromCloudRows: false,
}));
/** Whether the list mounts as the phone's drawer does. */
const mountedIn = { drawer: false };

function Mount(): ReactNode {
  const flags = {
    unreadFailure: false,
    pendingApproval: false,
    pendingInterview: false,
    pendingFork: false,
    unreadDone: false,
    unreadCount: null,
  };
  const { rows } = useCloudNotificationsStore.getState();
  const store = createNotificationIndicatorsStore(
    tabIndicators.fromCloudRows
      ? selectCloudNotificationIndicators(
          rows,
          TABS.map((tab) => tab.epicId),
          Object.values(rows).flatMap((row) =>
            row?.entry.chatId == null ? [] : [row.entry.chatId],
          ),
        )
      : {
          epics: Object.fromEntries(
            tabIndicators.failedEpics.map((id) => [
              id,
              { ...flags, unreadFailure: true },
            ]),
          ),
          chats: {},
        },
  );
  return (
    <TestRouterProvider>
      <QueryClientProvider client={queryClient}>
        <NotificationFeedModeContext.Provider value="cloud">
          <NotificationIndicatorsContext.Provider value={store}>
            <StrictMode>
              <TaskListInDrawerContext value={mountedIn.drawer}>
                <TaskList controller={controller()} edge="left" />
              </TaskListInDrawerContext>
            </StrictMode>
          </NotificationIndicatorsContext.Provider>
        </NotificationFeedModeContext.Provider>
      </QueryClientProvider>
    </TestRouterProvider>
  );
}

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  __resetAgentActivityStoreForTests();
  for (const tab of TABS) {
    useEpicCanvasStore
      .getState()
      .seedEpic(tab.epicId, { tabId: tab.id, name: tab.epicId }, []);
  }
  useEpicCanvasStore.setState({ activeTabId: `tab-${SELECTED}` });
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
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  useCloudNotificationsStore.getState().reset();
  tabIndicators.failedEpics = [];
  tabIndicators.fromCloudRows = false;
  mountedIn.drawer = false;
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
};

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
    if (id === "task-row-needs-you-label") found.push("needs-you");
    if (id === "side-tab-failed-chip" || id === "task-row-failed-glyph") {
      found.push("failed");
    }
  }
  return found;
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
      within(row).getByTestId("task-row-needs-you-label").textContent,
    ).toBe("1 needs you");
    expect(row.textContent).not.toMatch(/worker|Working/);
  });

  it("shows its idle line only when none of the marks shows", async () => {
    stage([{ ...NOTHING, task: SELECTED }]);
    const row = await rowOf(SELECTED);

    expect(marksOf(row)).toEqual([]);
    expect(row.textContent).toMatch(/Idle/);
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

  it("shows Failed for a task with no session whose tab reads a failure", async () => {
    stage([{ ...NOTHING, session: false }]);
    tabIndicators.failedEpics = [OTHER];
    const row = await rowOf(OTHER);

    expect(marksOf(row)).toEqual(["failed"]);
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

describe("in the phone's drawer", () => {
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
    "reads no failure from either when nothing failed (session %s)",
    async (session) => {
      stage([{ ...NOTHING, session }]);
      tabIndicators.fromCloudRows = true;
      const row = await rowOf(OTHER);

      expect(marksOf(row)).toEqual([]);
    },
  );
});
