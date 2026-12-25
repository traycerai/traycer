import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import {
  createNotificationIndicatorsStore,
  NotificationIndicatorsContext,
} from "@/components/notifications/notification-indicator-context";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  forgetChatCreatedHere,
  noteChatCreatedHere,
} from "@/lib/bots-in-tasks/created-here";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import { taskPanelLayout } from "@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout";
import { TaskPanelBotsTab } from "@/components/task-bots/task-panel/task-panel-bots-tab";
import { TaskPanelDrawerContext } from "@/components/task-bots/task-panel/task-panel-drawer-context";
import { TaskPanelScrollerContext } from "@/components/task-bots/task-panel/task-rail-context";
import { useOpenTaskBots } from "@/components/task-bots/task-panel/use-task-bots";

import { TaskHoverCard } from "../task-hover-card";
import { chatProjection, coolAllEpics, warmEpic } from "./warm-epic-fixture";

/**
 * New thread on a task's hover card is offered only under a bot a person may
 * write to, as the bot's message box says: not while its chat is being
 * updated or could not be checked, and again once it is a stated bot. A task
 * that is not open has no migration state to read, so only a stated bot is
 * open there.
 */

const assistant = vi.hoisted(() => ({ task: false }));
vi.mock("@/hooks/epic/use-is-assistant-task", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-is-assistant-task")
  >()),
  useIsAssistantTask: (epicId: string | null) =>
    assistant.task && epicId === OPEN_TASK,
}));

const OPEN_TASK = "task-hover-open";
const CLOSED_TASK = "task-hover-closed";
/** The computer an open task's session runs on in these fixtures. */
const SESSION_HOST = "test-host";
const OTHER_HOST = "other-host";
const OWNER = "owner-1";

const closedTask = vi.hoisted((): { rows: unknown[] } => ({ rows: [] }));
const viewer = vi.hoisted((): { id: string | null } => ({ id: "owner-1" }));

vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => viewer.id,
}));
vi.mock("@/hooks/host/use-effective-host-id", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-effective-host-id")
  >()),
  useEffectiveHostId: () => "test-host",
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-client-for-host-id")
  >()),
  useHostClientForHostId: () => ({}),
}));
vi.mock("@/hooks/host/use-host-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/host/use-host-query")>()),
  useHostQuery: () => ({
    data: { kind: "snapshot", chats: closedTask.rows },
    isError: false,
    fetchStatus: "idle",
  }),
}));
vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);
vi.mock("../task-card-status", () => ({ TaskCardStatus: () => null }));

const DONE: ChatMigrationResult = {
  runId: 1,
  quiet: false,
  outcome: "done",
  reason: null,
  kindlessAreUpdating: false,
  chatCreateReadiness: "ready",
  uncheckedChatIds: [],
  setAsideChatIds: [],
  counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
};

function signIn(userId: string | null): void {
  viewer.id = userId;
  useAuthStore.setState({
    profile:
      userId === null
        ? null
        : { userId, userName: "Person", email: "person@example.com" },
  });
}

const indicators = createNotificationIndicatorsStore({ epics: {}, chats: {} });

beforeEach(() => {
  taskPanelLayout.reset();
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT, overrides: {} });
  useTaskPanelStore.setState(useTaskPanelStore.getInitialState(), true);
  signIn(null);
  useTaskPanelStore.setState(useTaskPanelStore.getInitialState(), true);
  useThreadReadStore.setState({ byViewer: {}, byChatId: {} });
  signIn(OWNER);
  recordNegotiatedHostManifest(SESSION_HOST, {
    "epic.createChat": { major: 1, minor: 6 },
  });
  indicators.setState({ epics: {}, chats: {} }, true);
});

afterEach(() => {
  assistant.task = false;
  cleanup();
  coolAllEpics();
  resetNegotiatedManifests();
  signIn(null);
  useTaskPanelStore.setState(useTaskPanelStore.getInitialState(), true);
  useThreadReadStore.setState({ byViewer: {}, byChatId: {} });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useLeftPanelStore.setState({
    activePanelIdByTabId: {},
    mainCollapsedByTabId: {},
  });
  closedTask.rows = [];
  vi.restoreAllMocks();
});

function setHostIndicatorAnswer(
  hostId: string,
  chatIds: ReadonlyArray<string>,
  unreadIds: ReadonlySet<string>,
): void {
  indicators.setState((state) => ({
    ...state,
    byOriginHostId: {
      ...state.byOriginHostId,
      [hostId]: {
        epics: {},
        chats: Object.fromEntries(
          chatIds.map((chatId) => [
            chatId,
            {
              pendingFork: false,
              pendingApproval: false,
              pendingInterview: false,
              unreadFailure: false,
              unreadDone: unreadIds.has(chatId),
              unreadCount: 0,
              unreadWorthReading: unreadIds.has(chatId),
            },
          ]),
        ),
      },
    },
  }));
}

function unreadReplies(...chatIds: ReadonlyArray<string>): void {
  setHostIndicatorAnswer(SESSION_HOST, chatIds, new Set(chatIds));
}

function renderCard(taskId: string): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <NotificationIndicatorsContext.Provider value={indicators}>
          <TaskHoverCard
            task={{
              id: taskId,
              title: "A task",
              onOpen: () => undefined,
              servingHostId: null,
              tabId: "tab-1",
              factoryBadge: null,
              environmentName: null,
              counts: null,
              close: {
                label: "Close",
                testId: "tab-close-task-1",
                disabled: false,
                onClose: () => undefined,
              },
            }}
          />
        </NotificationIndicatorsContext.Provider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

function offersNewThread(): boolean {
  return screen.queryByRole("button", { name: "New thread" }) !== null;
}

function setResult(result: Partial<ChatMigrationResult>): void {
  const handle = __getOpenEpicRegistryForTests().peek(OPEN_TASK);
  if (handle === null) throw new Error("the task is not open");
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

function stateKind(chatKind: "bot"): void {
  const handle = __getOpenEpicRegistryForTests().peek(OPEN_TASK);
  if (handle === null) throw new Error("the task is not open");
  const { chats } = handle.store.getState();
  act(() => {
    handle.store.setState({
      chats: {
        ...chats,
        byId: Object.fromEntries(
          Object.entries(chats.byId).map(([id, chat]) => [
            id,
            { ...chat, chatKind },
          ]),
        ),
      },
    });
  });
}

function openTaskWithKindlessBot(): void {
  warmEpic(OPEN_TASK, [
    chatProjection("bot-1", {
      title: "A bot",
      userId: OWNER,
      hostId: SESSION_HOST,
    }),
  ]);
}

describe("the hover card of an open task", () => {
  it.each([
    [
      "is named unchecked",
      {
        uncheckedChatIds: [
          { ownerUserId: OWNER, chatId: "bot-1", reason: "no-evidence" },
        ],
      },
    ],
    ["is being updated", { kindlessAreUpdating: true }],
  ] as const)(
    "offers no New thread under a kind-less bot that %s, and offers it once the bot is stated",
    (_title, result) => {
      openTaskWithKindlessBot();
      renderCard(OPEN_TASK);
      setResult(result);
      expect(screen.getByText("A bot")).not.toBeNull();
      expect(offersNewThread()).toBe(false);

      stateKind("bot");

      expect(offersNewThread()).toBe(true);
    },
  );
});

describe("the hover card of an open task, under a bot with no stated kind that a person may write to", () => {
  afterEach(() => {
    forgetChatCreatedHere("bot-1");
  });

  it("offers New thread under a chat this window made", () => {
    noteChatCreatedHere("bot-1");
    openTaskWithKindlessBot();

    renderCard(OPEN_TASK);

    expect(offersNewThread()).toBe(true);
  });

  it("offers none while the chat is only being updated, beside them", () => {
    openTaskWithKindlessBot();
    renderCard(OPEN_TASK);

    setResult({ kindlessAreUpdating: true });

    expect(offersNewThread()).toBe(false);
  });
});

describe("the hover card of a task that is not open", () => {
  function row(chatKind: "bot" | null) {
    return {
      chatId: "bot-1",
      ownerUserId: OWNER,
      originHostId: SESSION_HOST,
      title: "A bot",
      isTitleEditedByUser: false,
      parentChatId: null,
      createdAt: 1,
      updatedAt: 1,
      archived: false,
      archivedAt: null,
      runSettingsSummary: null,
      revision: 1,
      visibility: "private",
      origin: "own",
      docResident: false,
      head: null,
      evicted: false,
      pendingMove: false,
      ...(chatKind === null ? {} : { chatKind }),
    };
  }

  it("offers no New thread under a kind-less bot, which only its computer can say is open", () => {
    closedTask.rows = [row(null)];

    renderCard(CLOSED_TASK);

    expect(screen.getByText("A bot")).not.toBeNull();
    expect(offersNewThread()).toBe(false);
  });

  it("offers New thread under a bot its record states", () => {
    closedTask.rows = [row("bot")];

    renderCard(CLOSED_TASK);

    expect(offersNewThread()).toBe(true);
  });
});

/** The person (or another) the open task's records name as a chat's starter. */
function startedBy(
  chatId: string,
  starterUserId: string,
  hostId: string,
): void {
  const handle = __getOpenEpicRegistryForTests().peek(OPEN_TASK);
  if (handle === null) throw new Error("the task is not open");
  const held = handle.store.getState().chatRecordStarters;
  act(() => {
    handle.store.setState({
      chatRecordStarters: {
        ...held,
        [chatRecordKey(OWNER, hostId, chatId)]: starterUserId,
      },
    });
  });
}

const TEAMMATE = "teammate-1";

describe("the hover card's links to the task's column panels", () => {
  /** Five bots, one more than the card lists, and a thread waiting unread. */
  function openTaskWithMoreBotsAndAThread(): void {
    const bots = [1, 2, 3, 4, 5].map((index) =>
      chatProjection(`bot-${String(index)}`, {
        title: `Bot ${String(index)}`,
        chatKind: "bot",
        userId: OWNER,
        hostId: SESSION_HOST,
        createdAt: index,
      }),
    );
    // The person last saw the thread before it moved.
    useThreadReadStore.setState({
      byChatId: { "thread-1": { lastSeenAt: 1 } },
    });
    warmEpic(OPEN_TASK, [
      ...bots,
      chatProjection("thread-1", {
        title: "A thread",
        chatKind: "thread",
        threadOf: "bot-1",
        userId: OWNER,
        hostId: SESSION_HOST,
        createdAt: 6,
        updatedAt: 6,
      }),
    ]);
    startedBy("thread-1", OWNER, SESSION_HOST);
    unreadReplies("thread-1");
  }

  function switchOff(...regions: ReadonlyArray<"railBots">) {
    for (const region of regions) {
      useLayoutStore.getState().setRegionValues(region, { shown: "hidden" });
    }
  }

  it("offers the full panel, the remaining bots and the Threads link", () => {
    openTaskWithMoreBotsAndAThread();
    renderCard(OPEN_TASK);

    expect(
      screen.getByRole("button", { name: "Open the full panel" }),
    ).not.toBeNull();
    expect(screen.getByText("1 more bot")).not.toBeNull();
    expect(screen.getByText("Threads")).not.toBeNull();
    expect(
      screen
        .getByText("Threads")
        .parentElement?.querySelector(".lucide-thread-spool"),
    ).not.toBeNull();
  });

  it("offers no Add a bot in the assistant task, and keeps the other links", () => {
    assistant.task = true;
    openTaskWithMoreBotsAndAThread();
    renderCard(OPEN_TASK);

    expect(screen.queryByRole("button", { name: "Add a bot" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Open the full panel" }),
    ).not.toBeNull();
    expect(screen.getByText("1 more bot")).not.toBeNull();
    expect(screen.getByText("Threads")).not.toBeNull();
  });

  it.each([
    { task: "an ordinary task", assistantTask: false },
    { task: "the assistant task", assistantTask: true },
  ])(
    "offers New thread under a bot outside the assistant task alone: $task",
    ({ assistantTask }) => {
      assistant.task = assistantTask;
      openTaskWithMoreBotsAndAThread();
      renderCard(OPEN_TASK);

      expect(screen.getByText("1 more bot")).not.toBeNull();
      expect(
        screen.queryAllByRole("button", { name: "New thread" }).length > 0,
      ).toBe(!assistantTask);
    },
  );

  it("keeps every link when a stored layout hides Bots, which the rail always draws", () => {
    openTaskWithMoreBotsAndAThread();
    switchOff("railBots");
    renderCard(OPEN_TASK);

    expect(
      screen.getByRole("button", { name: "Open the full panel" }),
    ).not.toBeNull();
    expect(screen.getByText("1 more bot")).not.toBeNull();
  });

  it.each(["mine", "all"] as const)(
    "clears Bots search and shows the unread thread when the Threads row is clicked, preserving %s",
    (filter) => {
      openTaskWithMoreBotsAndAThread();
      const handle = __getOpenEpicRegistryForTests().peek(OPEN_TASK);
      if (handle === null) throw new Error("the task is not open");
      handleHostIds.set(handle, SESSION_HOST);
      act(() => {
        handle.store.setState({ snapshotLoaded: true });
      });
      const tabId = useEpicCanvasStore
        .getState()
        .openEpicTab(OPEN_TASK, "Task");
      useTaskPanelStore.getState().setThreadFilter(tabId, filter);
      useLeftPanelStore.setState({
        activePanelIdByTabId: { [tabId]: "artifacts" },
        mainCollapsedByTabId: { [tabId]: true },
      });

      function MountedBots(): ReactNode {
        const bots = useOpenTaskBots(OPEN_TASK);
        const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
        return (
          <div ref={setScroller}>
            <TaskPanelScrollerContext value={scroller}>
              <TaskPanelBotsTab
                epicId={OPEN_TASK}
                tabId={tabId}
                sessionHostId={SESSION_HOST}
                bots={bots}
                frontBotId={null}
              />
            </TaskPanelScrollerContext>
          </div>
        );
      }

      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      render(
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>
            <NotificationIndicatorsContext.Provider value={indicators}>
              <EpicSessionContext value={handle}>
                <TaskPanelDrawerContext value={null}>
                  <TaskHoverCard
                    task={{
                      id: OPEN_TASK,
                      title: "A task",
                      onOpen: () => undefined,
                      servingHostId: null,
                      tabId,
                      factoryBadge: null,
                      environmentName: null,
                      counts: null,
                      close: {
                        label: "Close",
                        testId: "tab-close-task-1",
                        disabled: false,
                        onClose: () => undefined,
                      },
                    }}
                  />
                  <MountedBots />
                </TaskPanelDrawerContext>
              </EpicSessionContext>
            </NotificationIndicatorsContext.Provider>
          </TooltipProvider>
        </QueryClientProvider>,
      );

      const search = screen.getByTestId<HTMLInputElement>(
        "task-panel-bots-search-input",
      );
      fireEvent.change(search, { target: { value: "zzz-no-match" } });
      expect(search.value).toBe("zzz-no-match");
      expect(screen.queryByTestId("task-panel-thread-row")).toBeNull();

      fireEvent.click(screen.getByText("Threads"));

      expect(useLeftPanelStore.getState().activePanelIdByTabId[tabId]).toBe(
        "bots",
      );
      expect(useLeftPanelStore.getState().isMainCollapsed(tabId)).toBe(false);
      expect(search.value).toBe("");
      expect(screen.getByTestId("task-panel-thread-row").textContent).toContain(
        "A thread",
      );
      expect(useTaskPanelStore.getState().threadFilterByTabId[tabId]).toBe(
        filter,
      );
    },
  );
});

describe("the hover card's unread threads", () => {
  /** Reads of every thread stop before the thread's `updatedAt` of 6. */
  function sawThreadsEarly(...ids: ReadonlyArray<string>): void {
    useThreadReadStore.setState({
      byChatId: Object.fromEntries(ids.map((id) => [id, { lastSeenAt: 1 }])),
    });
  }

  function bot(index: number) {
    return chatProjection(`bot-${String(index)}`, {
      title: `Bot ${String(index)}`,
      chatKind: "bot",
      userId: OWNER,
      hostId: SESSION_HOST,
      createdAt: index,
    });
  }

  function thread(id: string, under: string, hostId: string) {
    return chatProjection(id, {
      title: id,
      chatKind: "thread",
      threadOf: under,
      userId: OWNER,
      hostId,
      createdAt: 6,
      updatedAt: 6,
    });
  }

  describe("of an open task", () => {
    it("updates the thread count from the host-scoped indicator as it is read", async () => {
      const threadId = "same-id-on-two-hosts";
      const state = (unreadDone: boolean) => ({
        pendingFork: false,
        pendingApproval: false,
        pendingInterview: false,
        unreadFailure: false,
        unreadDone,
        unreadCount: 0,
        unreadWorthReading: unreadDone,
      });
      indicators.setState({
        epics: {},
        chats: {},
        byOriginHostId: {
          [SESSION_HOST]: { epics: {}, chats: { [threadId]: state(false) } },
          [OTHER_HOST]: { epics: {}, chats: { [threadId]: state(true) } },
        },
      });
      sawThreadsEarly(threadId);
      warmEpic(OPEN_TASK, [bot(1), thread(threadId, "bot-1", SESSION_HOST)]);
      startedBy(threadId, OWNER, SESSION_HOST);
      renderCard(OPEN_TASK);

      await waitFor(() => expect(screen.queryByText("1 unread")).toBeNull());
      act(() =>
        setHostIndicatorAnswer(SESSION_HOST, [threadId], new Set([threadId])),
      );
      expect(await screen.findByText("1 unread")).not.toBeNull();
      act(() => setHostIndicatorAnswer(SESSION_HOST, [threadId], new Set()));
      await waitFor(() => expect(screen.queryByText("1 unread")).toBeNull());
    });

    it("counts an unread thread the person started and not one a teammate started", () => {
      unreadReplies("mine", "theirs");
      sawThreadsEarly("mine", "theirs");
      warmEpic(OPEN_TASK, [
        bot(1),
        thread("mine", "bot-1", SESSION_HOST),
        thread("theirs", "bot-1", SESSION_HOST),
      ]);
      startedBy("mine", OWNER, SESSION_HOST);
      startedBy("theirs", TEAMMATE, SESSION_HOST);

      renderCard(OPEN_TASK);

      expect(screen.getByText("1 unread")).not.toBeNull();
    });

    it("counts across every bot, the ones beyond the four the card lists too", () => {
      unreadReplies("in-first", "in-fifth");
      sawThreadsEarly("in-first", "in-fifth");
      warmEpic(OPEN_TASK, [
        ...[1, 2, 3, 4, 5].map(bot),
        thread("in-first", "bot-1", SESSION_HOST),
        thread("in-fifth", "bot-5", SESSION_HOST),
      ]);
      startedBy("in-first", OWNER, SESSION_HOST);
      startedBy("in-fifth", OWNER, SESSION_HOST);

      renderCard(OPEN_TASK);

      expect(screen.getByText("1 more bot")).not.toBeNull();
      expect(screen.getByText("2 unread")).not.toBeNull();
    });

    it("shows no row when every unread thread is a teammate's", () => {
      unreadReplies("theirs");
      sawThreadsEarly("theirs");
      warmEpic(OPEN_TASK, [bot(1), thread("theirs", "bot-1", SESSION_HOST)]);
      startedBy("theirs", TEAMMATE, SESSION_HOST);

      renderCard(OPEN_TASK);

      expect(screen.queryByText(/unread/)).toBeNull();
    });

    it("does not count a thread from this device's read timestamp alone", () => {
      sawThreadsEarly("mine");
      warmEpic(OPEN_TASK, [bot(1), thread("mine", "bot-1", SESSION_HOST)]);
      startedBy("mine", OWNER, SESSION_HOST);

      renderCard(OPEN_TASK);

      expect(screen.queryByText(/unread/)).toBeNull();
    });

    it("shows no row for a thread the person started and has read", () => {
      useThreadReadStore.setState({
        byChatId: { mine: { lastSeenAt: 6 } },
      });
      warmEpic(OPEN_TASK, [bot(1), thread("mine", "bot-1", SESSION_HOST)]);
      startedBy("mine", OWNER, SESSION_HOST);

      renderCard(OPEN_TASK);

      expect(screen.queryByText(/unread/)).toBeNull();
    });

    it("counts nothing while the person is not known", () => {
      signIn(null);
      unreadReplies("mine");
      sawThreadsEarly("mine");
      warmEpic(OPEN_TASK, [bot(1), thread("mine", "bot-1", SESSION_HOST)]);
      startedBy("mine", OWNER, SESSION_HOST);

      renderCard(OPEN_TASK);

      expect(screen.queryByText(/unread/)).toBeNull();
    });
  });

  describe("of a task that is not open", () => {
    function record(
      chatId: string,
      extra: Record<string, unknown>,
    ): Record<string, unknown> {
      return {
        chatId,
        ownerUserId: OWNER,
        originHostId: SESSION_HOST,
        title: chatId,
        isTitleEditedByUser: false,
        parentChatId: null,
        createdAt: 1,
        updatedAt: 6,
        archived: false,
        archivedAt: null,
        runSettingsSummary: null,
        revision: 1,
        visibility: "private",
        origin: "own",
        docResident: false,
        head: null,
        evicted: false,
        pendingMove: false,
        ...extra,
      };
    }

    function closedBot(index: number): Record<string, unknown> {
      return record(`bot-${String(index)}`, { chatKind: "bot" });
    }

    function closedThread(
      id: string,
      under: string,
      starterUserId: string | undefined,
    ): Record<string, unknown> {
      return record(id, {
        chatKind: "thread",
        threadOf: under,
        ...(starterUserId === undefined ? {} : { starterUserId }),
      });
    }

    it("counts an unread thread its record says the person started and not a teammate's", () => {
      unreadReplies("mine", "theirs");
      sawThreadsEarly("mine", "theirs");
      closedTask.rows = [
        closedBot(1),
        closedThread("mine", "bot-1", OWNER),
        closedThread("theirs", "bot-1", TEAMMATE),
      ];

      renderCard(CLOSED_TASK);

      expect(screen.getByText("1 unread")).not.toBeNull();
    });

    it("counts across every bot, the ones beyond the four the card lists too", () => {
      unreadReplies("in-first", "in-fifth");
      sawThreadsEarly("in-first", "in-fifth");
      closedTask.rows = [
        ...[1, 2, 3, 4, 5].map(closedBot),
        closedThread("in-first", "bot-1", OWNER),
        closedThread("in-fifth", "bot-5", OWNER),
      ];

      renderCard(CLOSED_TASK);

      expect(screen.getByText("2 unread")).not.toBeNull();
    });

    it("counts a thread whose record names no starter when the person owns it", () => {
      unreadReplies("older");
      sawThreadsEarly("older");
      closedTask.rows = [
        closedBot(1),
        closedThread("older", "bot-1", undefined),
      ];

      renderCard(CLOSED_TASK);

      expect(screen.getByText("1 unread")).not.toBeNull();
    });

    it("shows no row when every unread thread is a teammate's or the system's", () => {
      unreadReplies("theirs", "system");
      sawThreadsEarly("theirs", "system");
      closedTask.rows = [
        closedBot(1),
        closedThread("theirs", "bot-1", TEAMMATE),
        closedThread("system", "bot-1", "system"),
      ];

      renderCard(CLOSED_TASK);

      expect(screen.queryByText(/unread/)).toBeNull();
    });
  });
});
