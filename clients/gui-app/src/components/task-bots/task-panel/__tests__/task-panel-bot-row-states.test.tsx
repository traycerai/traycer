import { useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TooltipsSuppressedProvider } from "@/components/ui/tooltip-wrapper";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  EpicSessionHostClientContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { disposeAllChatSessions } from "@/lib/registries/chat-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { findPaneByRole } from "@/stores/epics/canvas/tile-tree";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import { useWorkerListOpen } from "@/stores/task-bots/working-agents-open-store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityStateForTests,
} from "@/stores/agent-activity-store";
import { __resetHostNotificationsStoreForTests } from "@/stores/notifications/host-notifications-store";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { useAuthStore } from "@/stores/auth/auth-store";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { taskPanelLayout } from "@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout";
import { TaskPanelBotsTab } from "../task-panel-bots-tab";
import { TaskPanelScrollerContext } from "../task-rail-context";
import type { TaskBotActivity, TaskBotState } from "../task-bots-model";
import { useOpenTaskBots } from "../use-task-bots";
import { reportChatApproval, reportChatFailure } from "./bot-marks-reads";
import {
  activityWords,
  drawn,
  drawnByTestId,
  onlyDrawn,
} from "./bot-marks-queries";

/**
 * A bot's row in the Bots panel, drawn from each combination of what it is
 * doing, Needs you and Failed. Where a press lands is in the
 * `task-panel-bot-row` browser spec.
 */

const EPIC_ID = "task-bot-row-states";
const HOST_ID = mockLocalHostEntry.hostId;
const OWNER_ID = "row-states-owner";
const BOT_ID = "row-states-bot";
const SEEN_AT = 1_000;
const UPDATED_AT = 2_000;

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

let queryClient: QueryClient;
let client: HostClient<HostRpcRegistry>;
let tabId = "";
let current: TaskBotState = restState();
let tooltipsSuppressed = true;
/** Whether the panel draws the bots as summarized, not with `current` laid over them. */
let summarized = false;

function restState(): TaskBotState {
  return {
    activity: "idle",
    needsYou: null,
    failed: false,
    ownFailed: false,
    activeWorkers: 0,
  };
}

/** A state as given, its own failure following Failed unless it says otherwise. */
function stateFrom(state: Partial<TaskBotState>): TaskBotState {
  return {
    ...restState(),
    ...state,
    ownFailed: state.ownFailed ?? state.failed ?? false,
  };
}

const BOT_CHAT = chatProjection(BOT_ID, {
  title: "Needle helper",
  userId: OWNER_ID,
  hostId: HOST_ID,
  chatKind: "bot",
  updatedAt: UPDATED_AT,
});

function warmTask(chats: ReadonlyArray<ChatProjection>): void {
  warmEpic(EPIC_ID, chats);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST_ID);
  handle.store.setState({ snapshotLoaded: true });
  tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
}

function Panel(): ReactNode {
  const bots = useOpenTaskBots(EPIC_ID);
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  return (
    <div ref={setScroller}>
      <TaskPanelScrollerContext value={scroller}>
        <TaskPanelBotsTab
          epicId={EPIC_ID}
          tabId={tabId}
          sessionHostId={HOST_ID}
          bots={
            summarized ? bots : bots.map((bot) => ({ ...bot, state: current }))
          }
          frontBotId={null}
        />
      </TaskPanelScrollerContext>
    </div>
  );
}

function Providers(props: { readonly children: ReactNode }): ReactNode {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={0}>
        <TooltipsSuppressedProvider value={tooltipsSuppressed}>
          <EpicSessionContext.Provider value={handle}>
            <EpicSessionHostClientContext.Provider value={client}>
              <EpicViewTabContext.Provider value={tabId}>
                {props.children}
              </EpicViewTabContext.Provider>
            </EpicSessionHostClientContext.Provider>
          </EpicSessionContext.Provider>
        </TooltipsSuppressedProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

let redraw: () => void = () => undefined;

function renderRow(state: Partial<TaskBotState>): HTMLElement {
  current = stateFrom(state);
  const view = render(<Panel />, { wrapper: Providers });
  redraw = () => {
    view.rerender(<Panel />);
  };
  return screen.getByTestId("task-panel-bot-row");
}

/** The bot's state changes under the row that is drawn. */
function changeState(state: Partial<TaskBotState>): void {
  current = stateFrom(state);
  act(() => {
    redraw();
  });
}

/** Focus moves to a field outside the panel, as Tab does to the search box. */
function focusElsewhere(): void {
  const field = document.createElement("input");
  document.body.append(field);
  act(() => {
    field.focus();
  });
}

function nameOf(row: HTMLElement): HTMLElement {
  return within(row).getByRole("button", { name: "Needle helper" });
}

/** The chats open in the task's bots pane, over every canvas the task has. */
function botsPaneChatIds(): string[] {
  const ids: string[] = [];
  for (const canvas of Object.values(
    useEpicCanvasStore.getState().canvasByTabId,
  )) {
    if (canvas === undefined) continue;
    const pane = findPaneByRole(canvas.root, "bots");
    if (pane === null) continue;
    for (const instanceId of pane.tabInstanceIds) {
      const tile = canvas.tilesByInstanceId[instanceId];
      if (tile !== undefined) ids.push(tile.id);
    }
  }
  return ids;
}

beforeEach(() => {
  taskPanelLayout.reset();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  warmTask([BOT_CHAT]);
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "task-bot-row-states",
    handlers: {},
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => (hostId === HOST_ID ? mockLocalHostEntry : null),
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
  );
  client = spine.createRequester(mockLocalHostEntry);
  current = restState();
  tooltipsSuppressed = true;
  summarized = false;
});

afterEach(() => {
  cleanup();
  useAuthStore.setState({ profile: null });
  __resetAgentActivityStoreForTests();
  __resetHostNotificationsStoreForTests();
  act(() => {
    useAppLocalNotificationsStore.getState().reset();
    useAppLocalNotificationsStore.getState().deactivateIdentity();
  });
  disposeAllChatSessions();
  coolAllEpics();
  queryClient.clear();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTaskPanelStore.setState(useTaskPanelStore.getInitialState(), true);
  act(() => {
    useThreadReadStore.setState({ byViewer: {}, byChatId: {} });
  });
});

function activityWord(row: HTMLElement): string {
  return activityWords(row);
}

describe("a bot's row for each activity, Needs you and Failed", () => {
  const ACTIVITIES: ReadonlyArray<readonly [TaskBotActivity, string]> = [
    ["working", "Working"],
    ["waiting", "Waiting"],
    ["idle", "Idle"],
  ];
  const COMBINATIONS = ACTIVITIES.flatMap(([activity, word]) =>
    [false, true].flatMap((needsYou) =>
      [false, true].map(
        (failed) => [activity, word, needsYou, failed] as const,
      ),
    ),
  );

  it.each(COMBINATIONS)(
    "%s, needs you %s, failed %s: says its word and the labels that hold, with no count",
    (activity, word, needsYou, failed) => {
      const row = renderRow({
        activity,
        needsYou: needsYou ? "reply" : null,
        failed,
        activeWorkers: activity === "idle" ? 0 : 3,
      });

      const words = activityWord(row);
      if (activity === "idle") {
        expect(words).toMatch(new RegExp(`^${word} · \\S`));
        expect(onlyDrawn(row, "bot-activity-word").textContent).toBe(word);
      } else {
        expect(words).toBe(word);
        expect(drawnByTestId(row, "bot-activity-time")).toHaveLength(0);
      }
      const marks = within(row).getByTestId("bot-state-marks");
      expect(marks.getAttribute("data-bot-activity")).toBe(activity);
      expect(marks.getAttribute("data-marks-fit")).toBe("full");
      expect(drawn(row, ".working-dots")).toHaveLength(
        activity === "working" ? 1 : 0,
      );
      expect(drawnByTestId(row, "bot-needs-you-label")).toHaveLength(
        needsYou ? 1 : 0,
      );
      expect(drawnByTestId(row, "side-tab-failed-chip")).toHaveLength(
        failed ? 1 : 0,
      );
      // No digit anywhere on the line but in a resting bot's time.
      for (const part of [
        ...drawnByTestId(row, "bot-activity-word"),
        ...drawnByTestId(row, "bot-needs-you-label"),
        ...drawnByTestId(row, "side-tab-failed-chip"),
      ]) {
        expect(part.textContent).not.toMatch(/\d/);
      }
      expect(row.textContent).not.toMatch(/workers?\b/i);
    },
  );

  it("reads its marks left to right: the activity, then Needs you, then Failed", () => {
    const row = renderRow({
      activity: "waiting",
      needsYou: "reply",
      failed: true,
    });

    const word = onlyDrawn(row, "bot-activity-word");
    const label = onlyDrawn(row, "bot-needs-you-label");
    const chip = onlyDrawn(row, "side-tab-failed-chip");
    const follows = (first: Element, second: Element): boolean =>
      (first.compareDocumentPosition(second) &
        Node.DOCUMENT_POSITION_FOLLOWING) !==
      0;
    expect(follows(word, label)).toBe(true);
    expect(follows(label, chip)).toBe(true);
  });
});

describe("a bot's resting words", () => {
  it("says Idle with its time for a bot the person has not looked at", () => {
    const row = renderRow({});

    expect(activityWord(row)).toMatch(/^Idle · \S+/);
  });

  it("says Replied with its time for a bot that moved since the person saw it, only at rest", () => {
    act(() => {
      useThreadReadStore.setState({
        byChatId: {
          [BOT_ID]: { lastSeenAt: SEEN_AT },
        },
      });
    });
    const resting = renderRow({});
    expect(activityWord(resting)).toMatch(/^Replied · \S+/);
    cleanup();

    const working = renderRow({ activity: "working" });
    expect(activityWord(working)).toBe("Working");
    cleanup();

    const waiting = renderRow({ activity: "waiting" });
    expect(activityWord(waiting)).toBe("Waiting");
  });

  it("keeps the resting word and its time beside both labels", () => {
    act(() => {
      useThreadReadStore.setState({
        byChatId: {
          [BOT_ID]: { lastSeenAt: SEEN_AT },
        },
      });
    });
    const row = renderRow({ needsYou: "approval", failed: true });

    expect(activityWord(row)).toMatch(/^Replied · \S+/);
    expect(within(row).getByTestId("bot-needs-you-label")).toBeTruthy();
    expect(onlyDrawn(row, "side-tab-failed-chip")).toBeTruthy();
  });

  it("does not say Replied for a bot the person saw after its last move", () => {
    act(() => {
      useThreadReadStore.setState({
        byChatId: {
          [BOT_ID]: { lastSeenAt: UPDATED_AT },
        },
      });
    });

    expect(activityWord(renderRow({}))).toMatch(/^Idle /);
  });
});

describe("a bot's Needs you label", () => {
  it.each([
    ["approval", "approve an action"],
    ["reply", "a question"],
    ["secret", "approve a secret"],
  ] as const)(
    "names what a %s asks for a screen reader, with no native title",
    (reason, ask) => {
      const row = renderRow({ needsYou: reason });

      const label = within(row).getByTestId("bot-needs-you-label");
      expect(label.textContent).toBe(`Needs you: ${ask}`);
      expect(label.querySelector(".sr-only")?.textContent).toBe(`: ${ask}`);
      expect(row.querySelector("[title]")).toBeNull();
    },
  );

  it("shows what a reply asks in a tooltip when the label is hovered", async () => {
    tooltipsSuppressed = false;
    const row = renderRow({ needsYou: "reply" });

    await userEvent
      .setup()
      .hover(within(row).getByTestId("bot-needs-you-label"));

    expect((await screen.findByRole("tooltip")).textContent).toContain(
      "Needs you: a question",
    );
  });

  it("shows it over the row when the bot's name takes focus, and not while nothing is asked", async () => {
    tooltipsSuppressed = false;
    const asking = renderRow({ needsYou: "approval" });
    act(() => {
      within(asking).getByRole("button", { name: "Needle helper" }).focus();
    });
    expect((await screen.findByRole("tooltip")).textContent).toContain(
      "Needs you: approve an action",
    );
    cleanup();

    const quiet = renderRow({ activity: "working", failed: true });
    act(() => {
      within(quiet).getByRole("button", { name: "Needle helper" }).focus();
    });
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
});

describe("the tooltip on a bot's row opens only while the bot asks", () => {
  beforeEach(() => {
    tooltipsSuppressed = false;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("opens over the row on a hover while the bot asks", async () => {
    const row = renderRow({ needsYou: "approval" });

    await userEvent.setup().hover(nameOf(row));

    expect((await screen.findByRole("tooltip")).textContent).toContain(
      "Needs you: approve an action",
    );
  });

  it("does not open for a question that arrives after focus left the row", () => {
    vi.useFakeTimers();
    const row = renderRow({ activity: "working" });
    act(() => {
      nameOf(row).focus();
    });
    focusElsewhere();

    changeState({ activity: "working", needsYou: "approval" });

    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("does not open for a new question after the old one cleared while the name held focus and focus then left", () => {
    vi.useFakeTimers();
    const row = renderRow({ needsYou: "reply" });
    act(() => {
      nameOf(row).focus();
    });
    expect(screen.getByRole("tooltip").textContent).toContain("a question");

    changeState({});
    focusElsewhere();
    changeState({ needsYou: "secret" });

    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("opens again for a fresh focus while the new question stands", async () => {
    const row = renderRow({ needsYou: "reply" });
    act(() => {
      nameOf(row).focus();
    });
    await screen.findByRole("tooltip");
    changeState({});
    focusElsewhere();
    changeState({ needsYou: "secret" });

    act(() => {
      nameOf(screen.getByTestId("task-panel-bot-row")).focus();
    });

    expect((await screen.findByRole("tooltip")).textContent).toContain(
      "Needs you: approve a secret",
    );
  });
});

describe("a bot's row as something to press", () => {
  it.each([
    { activity: "working", activeWorkers: 2 },
    { activity: "waiting", activeWorkers: 1 },
    { activity: "working", activeWorkers: 0 },
  ] as const)(
    "has no worker count, tooltip or button of its own while $activity with $activeWorkers workers",
    (state) => {
      const row = renderRow({ ...state, needsYou: "reply", failed: true });

      const marks = within(row).getByTestId("bot-state-marks");
      expect(marks.querySelector("button, a, [role=button]")).toBeNull();
      expect(row.textContent).not.toMatch(/worker/i);
      expect(row.innerHTML).not.toMatch(/show these workers|open bot/i);
      expect(
        within(row).queryByRole("button", { name: /workers|open bot/i }),
      ).toBeNull();
    },
  );

  it("opens the bot with one press on its name and opens no list", async () => {
    const row = renderRow({ activity: "working", activeWorkers: 2 });

    await userEvent
      .setup()
      .click(within(row).getByRole("button", { name: "Needle helper" }));

    expect(botsPaneChatIds()).toEqual([BOT_ID]);
    expect(
      renderHook(() => useWorkerListOpen(EPIC_ID, BOT_ID)).result.current,
    ).toBeNull();
  });
});

describe("each row of a bot and its threads shows its own marks", () => {
  const THREAD_ID = "row-states-thread";
  const WORKER_ID = "row-states-worker";

  function chatOf(
    id: string,
    overrides: Partial<ChatProjection>,
  ): ChatProjection {
    return chatProjection(id, {
      title: id,
      userId: OWNER_ID,
      hostId: HOST_ID,
      updatedAt: UPDATED_AT,
      ...overrides,
    });
  }

  const THREAD = chatOf(THREAD_ID, { chatKind: "thread", threadOf: BOT_ID });

  // The thread is the person's own: they started it.
  beforeEach(() => {
    useAuthStore.setState({
      profile: { userId: OWNER_ID, userName: "Owner", email: "o@example.test" },
    });
  });

  /** Draws the Bots panel of a task of `chats`, over the real summaries. */
  function renderSummarized(chats: ReadonlyArray<ChatProjection>): {
    readonly bot: HTMLElement;
    readonly thread: HTMLElement;
  } {
    coolAllEpics();
    warmTask([BOT_CHAT, ...chats]);
    summarized = true;
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    act(() => {
      handle.store.setState({
        chatRecordStarters: {
          [chatRecordKey(OWNER_ID, THREAD_ID)]: OWNER_ID,
        },
      });
    });
    render(<Panel />, { wrapper: Providers });
    return {
      bot: screen.getByTestId("task-panel-bot-row"),
      thread: screen.getByTestId("task-panel-thread-row"),
    };
  }

  function working(...ids: ReadonlyArray<string>): void {
    act(() => {
      __setAgentActivityStateForTests(
        { [EPIC_ID]: { working: [...ids], turn: [...ids] } },
        "local",
        "connected",
      );
    });
  }

  function workingInBackground(...ids: ReadonlyArray<string>): void {
    act(() => {
      __setAgentActivityStateForTests(
        { [EPIC_ID]: { working: [...ids], turn: [] } },
        "local",
        "connected",
      );
    });
  }

  it("reads Idle on the bot's row while only its thread works, and draws the working dots on the thread's row", () => {
    working(THREAD_ID);
    const { bot, thread } = renderSummarized([THREAD]);

    expect(activityWord(bot)).toMatch(/^Idle · \S/);
    expect(drawn(bot, ".working-dots")).toHaveLength(0);
    expect(drawn(thread, ".working-dots")).toHaveLength(1);
  });

  it("reads Replied on the bot's row while only its thread works, once the bot moved since the person saw it", () => {
    act(() => {
      useThreadReadStore.setState({
        byViewer: { [OWNER_ID]: { [BOT_ID]: { lastSeenAt: SEEN_AT } } },
        byChatId: { [BOT_ID]: { lastSeenAt: SEEN_AT } },
      });
    });
    working(THREAD_ID);
    const { bot } = renderSummarized([THREAD]);

    expect(activityWord(bot)).toMatch(/^Replied · \S/);
  });

  it.each([
    ["in a turn", "Working", working],
    ["only in the background", "Waiting", workingInBackground],
  ] as const)(
    "reads %s a worker under the bot as %s on the bot's row",
    (_when, word, workerIs) => {
      workerIs(WORKER_ID);
      const { bot } = renderSummarized([
        THREAD,
        chatOf(WORKER_ID, { chatKind: "agent", parentId: BOT_ID }),
      ]);

      expect(activityWord(bot)).toBe(word);
    },
  );

  it("marks a thread's row, and not the bot's, for a worker under the thread that works", () => {
    working(WORKER_ID);
    const { bot, thread } = renderSummarized([
      THREAD,
      chatOf(WORKER_ID, { chatKind: "agent", parentId: THREAD_ID }),
    ]);

    expect(activityWord(bot)).toMatch(/^Idle /);
    expect(drawn(bot, ".working-dots")).toHaveLength(0);
    expect(drawn(thread, ".working-dots")).toHaveLength(1);
  });

  it("marks a thread's row, and not the bot's, for a worker under the thread that needs the person", () => {
    reportChatApproval(EPIC_ID, WORKER_ID);
    const { bot, thread } = renderSummarized([
      THREAD,
      chatOf(WORKER_ID, { chatKind: "agent", parentId: THREAD_ID }),
    ]);

    expect(drawnByTestId(bot, "bot-needs-you-label")).toHaveLength(0);
    expect(drawn(thread, ".bg-warning")).toHaveLength(1);
  });

  it.each([
    ["thread", THREAD_ID, null],
    ["worker under the thread", WORKER_ID, THREAD_ID],
  ] as const)(
    "shows Failed on a thread's row, and not on the bot's, for a failure on the %s",
    (_where, failedId, workerParent) => {
      reportChatFailure(EPIC_ID, HOST_ID, failedId);
      const { bot, thread } = renderSummarized([
        THREAD,
        ...(workerParent === null
          ? []
          : [chatOf(WORKER_ID, { chatKind: "agent", parentId: workerParent })]),
      ]);

      expect(drawnByTestId(bot, "side-tab-failed-chip")).toHaveLength(0);
      expect(drawnByTestId(thread, "thread-failed-glyph")).toHaveLength(1);
      expect(thread.textContent).toContain("Failed");
    },
  );
});
