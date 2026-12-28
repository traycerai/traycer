import {
  beginChatLiveMove,
  completeChatLiveMoveRequest,
  clearChatLiveMove,
  failChatLiveMove,
  resetChatLiveMovesForTests,
  subscribeChatLiveMoves,
} from "@/lib/chats/chat-live-move-state";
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
import {
  createNotificationIndicatorsStore,
  NotificationIndicatorsContext,
} from "@/components/notifications/notification-indicator-context";
import type { SurfaceNotificationIndicators } from "@/stores/notifications/notification-indicator-state";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TooltipsSuppressedProvider } from "@/components/ui/tooltip-wrapper";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  EpicSessionHostClientContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { disposeAllChatSessions } from "@/lib/registries/chat-session-registry";
import { holdChatSession } from "@/stores/chats/test-support/held-chat-session";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  registerInitialChatHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { findPaneByRole } from "@/stores/epics/canvas/tile-tree";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import { useWorkerListOpen } from "@/stores/task-bots/working-agents-open-store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import {
  setPausedServices,
  usePausedServicesStore,
} from "@/stores/task-bots/paused-services-store";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { taskPanelLayout } from "@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout";
import { TaskPanelBotsTab } from "../task-panel-bots-tab";
import { TaskPanelScrollerContext } from "../task-rail-context";
import type { TaskBotActivity, TaskBotState } from "../task-bots-model";
import { useOpenTaskBots } from "../use-task-bots";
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
let indicators: SurfaceNotificationIndicators = { epics: {}, chats: {} };

/** The bot's host reports a reply from it that the person has not read. */
function unreadReply(chatId: string): SurfaceNotificationIndicators {
  const answer = {
    epics: {},
    chats: {
      [chatId]: {
        pendingApproval: false,
        pendingInterview: false,
        pendingFork: false,
        unreadFailure: false,
        unreadDone: true,
        unreadCount: 0,
        unreadWorthReading: true,
      },
    },
  };
  return { ...answer, byOriginHostId: { [HOST_ID]: answer } };
}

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

function warmTask(): void {
  warmEpic(EPIC_ID, [
    chatProjection(BOT_ID, {
      title: "Needle helper",
      userId: OWNER_ID,
      hostId: HOST_ID,
      chatKind: "bot",
      updatedAt: UPDATED_AT,
    }),
  ]);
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
          bots={bots.map((bot) => ({ ...bot, state: current }))}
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
  const store = createNotificationIndicatorsStore(indicators);
  const panel = (): ReactNode => (
    <NotificationIndicatorsContext value={store}>
      <Panel />
    </NotificationIndicatorsContext>
  );
  const view = render(panel(), { wrapper: Providers });
  redraw = () => {
    view.rerender(panel());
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
  warmTask();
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
  indicators = { epics: {}, chats: {} };
});

afterEach(() => {
  cleanup();
  resetChatLiveMovesForTests();
  disposeAllChatSessions();
  coolAllEpics();
  queryClient.clear();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTaskPanelStore.setState(useTaskPanelStore.getInitialState(), true);
  useInitialChatHandoffStore.getState().resetForTests();
  usePausedServicesStore.setState({ byTask: new Map() });
  useAuthStore.setState(useAuthStore.getInitialState());
  act(() => {
    useThreadReadStore.setState({ byViewer: {}, byChatId: {} });
  });
});

function activityWord(row: HTMLElement): string {
  return activityWords(row);
}

/** The service holds this bot's messages back, as the task's read says. */
function pause(chatId: string): void {
  act(() => {
    setPausedServices(EPIC_ID, new Map([[chatId, "Slack"]]));
  });
}

function follows(first: Element, second: Element): boolean {
  return (
    (first.compareDocumentPosition(second) &
      Node.DOCUMENT_POSITION_FOLLOWING) !==
    0
  );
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
    "%s, needs you %s, failed %s: says its word, or no Idle beside a label, with no count",
    (activity, word, needsYou, failed) => {
      const row = renderRow({
        activity,
        needsYou: needsYou ? "reply" : null,
        failed,
        activeWorkers: activity === "idle" ? 0 : 3,
      });

      if (activity === "idle" && (needsYou || failed)) {
        expect(drawnByTestId(row, "bot-activity-word")).toHaveLength(0);
        expect(drawnByTestId(row, "bot-activity-time")).toHaveLength(0);
      } else if (activity === "idle") {
        const words = activityWord(row);
        expect(words).toMatch(new RegExp(`^${word} · \\S`));
        expect(onlyDrawn(row, "bot-activity-word").textContent).toBe(word);
      } else {
        expect(activityWord(row)).toBe(word);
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
      expect(drawnByTestId(row, "bot-failed-ping")).toHaveLength(
        failed ? 1 : 0,
      );
      for (const ping of drawnByTestId(row, "bot-failed-ping")) {
        expect(ping.getAttribute("data-ping-count")).toBe("1");
        expect(ping.querySelector(".sr-only")?.textContent).toBe("Failed");
      }
      // No digit on the line but the failed ping's one and a resting bot's time.
      for (const part of [
        ...drawnByTestId(row, "bot-activity-word"),
        ...drawnByTestId(row, "bot-needs-you-label"),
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
    const ping = onlyDrawn(row, "bot-failed-ping");
    expect(follows(word, label)).toBe(true);
    expect(follows(label, ping)).toBe(true);
  });
});

describe("the bot being moved", () => {
  const move = {
    epicId: EPIC_ID,
    chatId: BOT_ID,
    operationId: "move",
    sourceHostId: HOST_ID,
    targetHostId: "destination",
    targetLabel: null,
    carriedMessages: null,
    carriedTranscriptWindow: null,
    retry: null,
  };
  it("notifies the moving row and its task without waking other rows", () => {
    const task = vi.fn();
    const row = vi.fn();
    const other = vi.fn();
    const release = [
      subscribeChatLiveMoves(EPIC_ID, null, task),
      subscribeChatLiveMoves(EPIC_ID, BOT_ID, row),
      subscribeChatLiveMoves(EPIC_ID, "another", other),
      subscribeChatLiveMoves("another", BOT_ID, other),
      subscribeChatLiveMoves("another", null, other),
    ];
    try {
      beginChatLiveMove(move);
      failChatLiveMove({ ...move, errorMessage: "Unavailable" });
      expect(task).toHaveBeenCalledTimes(2);
      expect(row).toHaveBeenCalledTimes(2);
      expect(other).not.toHaveBeenCalled();
    } finally {
      for (const stop of release) stop();
    }
  });
  it("keeps the working dots through the source shutdown and destination snapshot", () => {
    const row = renderRow({ activity: "working" });
    expect(activityWord(row)).toBe("Working");
    act(() => {
      beginChatLiveMove(move);
    });
    expect(activityWord(row)).toBe("Moving");
    expect(drawn(row, ".working-dots")).toHaveLength(1);
    changeState({ failed: true });
    expect(activityWord(row)).toBe("Moving");
    expect(drawnByTestId(row, "bot-failed-ping")).toHaveLength(0);
    act(() =>
      completeChatLiveMoveRequest({ ...move, ownerHostId: move.targetHostId }),
    );
    changeState({ activity: "working" });
    expect(activityWord(row)).toBe("Moving");
    act(() => clearChatLiveMove(EPIC_ID, BOT_ID));
    expect(activityWord(row)).toBe("Working");
  });
  it.each(["failure", "cancel", "reload"])(
    "reads a move on mount and restores the current activity on %s",
    (exit) => {
      beginChatLiveMove(move);
      const row = renderRow({});
      expect(activityWord(row)).toBe("Moving");
      changeState({ activity: "waiting" });
      act(() => {
        if (exit === "failure")
          failChatLiveMove({ ...move, errorMessage: "Unavailable" });
        else if (exit === "cancel") clearChatLiveMove(EPIC_ID, BOT_ID);
        else resetChatLiveMovesForTests();
      });
      expect(activityWord(row)).toBe("Waiting");
    },
  );
});

describe("a bot's resting words", () => {
  it("says Idle with its time for a bot the person has not looked at", () => {
    const row = renderRow({});

    expect(activityWord(row)).toMatch(/^Idle · \S+/);
  });

  it("does not mistake local activity for an unread reply", () => {
    act(() => {
      useThreadReadStore.setState({
        byChatId: {
          [BOT_ID]: { lastSeenAt: SEEN_AT },
        },
      });
    });
    const resting = renderRow({});
    expect(activityWord(resting)).toMatch(/^Idle · \S+/);
    cleanup();
    resetChatLiveMovesForTests();

    const working = renderRow({ activity: "working" });
    expect(activityWord(working)).toBe("Working");
    cleanup();
    resetChatLiveMovesForTests();

    const waiting = renderRow({ activity: "waiting" });
    expect(activityWord(waiting)).toBe("Waiting");
  });

  it("keeps Replied and its time beside both labels", () => {
    indicators = unreadReply(BOT_ID);
    const row = renderRow({ needsYou: "approval", failed: true });

    expect(activityWord(row)).toMatch(/^Replied · \S+/);
    expect(within(row).getByTestId("bot-needs-you-label")).toBeTruthy();
    expect(onlyDrawn(row, "bot-failed-ping")).toBeTruthy();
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

describe("a bot whose service holds its messages back", () => {
  it("reads Idle, its time and Slack paused, on its own row alone", () => {
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    const other = chatProjection("row-states-other", {
      title: "Other helper",
      userId: OWNER_ID,
      hostId: HOST_ID,
      chatKind: "bot",
      updatedAt: UPDATED_AT,
    });
    handle.store.setState((state) => ({
      chats: {
        allIds: [...state.chats.allIds, other.id],
        byId: { ...state.chats.byId, [other.id]: other },
      },
    }));
    pause(BOT_ID);
    render(<Panel />, { wrapper: Providers });

    const rows = screen.getAllByTestId("task-panel-bot-row");
    const [paused, quiet] = ["Needle helper", "Other helper"].map((name) => {
      const row = rows.find((candidate) =>
        within(candidate).queryByRole("button", { name }),
      );
      if (row === undefined) throw new Error(`no row for ${name}`);
      return row;
    });

    expect(activityWord(paused)).toMatch(/^Idle · \S+/);
    expect(onlyDrawn(paused, "bot-paused-label").textContent).toBe(
      "Slack paused",
    );
    expect(activityWord(quiet)).toMatch(/^Idle · \S+/);
    expect(drawnByTestId(quiet, "bot-paused-label")).toHaveLength(0);
  });

  it("drops the label once the service has stopped holding them back", () => {
    pause(BOT_ID);
    const row = renderRow({});
    expect(onlyDrawn(row, "bot-paused-label")).toBeTruthy();

    act(() => {
      setPausedServices(EPIC_ID, new Map());
    });

    expect(drawnByTestId(row, "bot-paused-label")).toHaveLength(0);
  });

  it("stands after Needs you and before Failed", () => {
    pause(BOT_ID);
    const row = renderRow({ needsYou: "reply", failed: true });

    const label = onlyDrawn(row, "bot-needs-you-label");
    const paused = onlyDrawn(row, "bot-paused-label");
    const ping = onlyDrawn(row, "bot-failed-ping");
    expect(follows(label, paused)).toBe(true);
    expect(follows(paused, ping)).toBe(true);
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
    resetChatLiveMovesForTests();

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

  it("drops the opening Working override once the live chat session has recorded message delivery", () => {
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: OWNER_ID,
        userName: "Owner",
        email: "owner@example.com",
      },
      contextMetadata: { userId: OWNER_ID, username: "Owner" },
    });
    registerInitialChatHandoff({
      hostId: HOST_ID,
      userId: OWNER_ID,
      epicId: EPIC_ID,
      chatId: BOT_ID,
      content: {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "Hi" }] },
        ],
      },
      settings: {
        ultracode: false,
        harnessId: "codex",
        model: "codex-test",
        permissionMode: "supervised",
        reasoningEffort: "high",
        serviceTier: null,
        agentMode: "epic",
        profileId: null,
      },
      worktreeIntent: null,
      placement: null,
      opensNewTask: true,
      messageId: "msg-opening",
      clientActionId: "cai-opening",
      createdAt: 1,
    });
    const session = holdChatSession({
      epicId: EPIC_ID,
      chatId: BOT_ID,
      hostId: HOST_ID,
      connectionStatus: "open",
      pendingApprovals: [],
      accessVerdict: { kind: "allowed" },
    });

    const row = renderRow({ activity: "idle" });
    expect(onlyDrawn(row, "bot-activity-word").textContent).toBe("Working");

    act(() => {
      session.store.setState({
        messageDelivery: {
          messageId: "msg-opening",
          revision: 1,
          state: {
            phase: "started",
            turnId: "turn-1",
            assistantMessageId: "asst-1",
          },
          worktreeIntent: null,
        },
      });
    });

    expect(onlyDrawn(row, "bot-activity-word").textContent).toBe("Idle");
  });
});
