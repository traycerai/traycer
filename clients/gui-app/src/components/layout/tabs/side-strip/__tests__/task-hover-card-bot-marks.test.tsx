import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useAgentActivityStore } from "@/stores/agent-activity-store";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import {
  __resetHostNotificationsStoreForTests,
  useHostNotificationsStore,
} from "@/stores/notifications/host-notifications-store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import {
  activityWords,
  drawn,
  drawnByTestId,
  onlyDrawn,
} from "@/components/task-bots/task-panel/__tests__/bot-marks-queries";
import { TaskHoverCard } from "../task-hover-card";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import {
  chatProjection,
  coolAllEpics,
  rowAhead,
  warmEpic,
  warmEpicAhead,
} from "./warm-epic-fixture";

/**
 * Each bot on a task's hover card says what it is doing, then Needs you and
 * Failed where they hold; past four bots the card lists the most urgent.
 */

const OPEN_TASK = "task-hover-marks";
const CLOSED_TASK = "task-hover-marks-closed";
const SESSION_HOST = "test-host";
const OWNER = "owner-1";

const closedTask = vi.hoisted((): { rows: unknown[] } => ({ rows: [] }));

vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "owner-1",
}));
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "test-host",
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => ({}),
}));
vi.mock("@/hooks/host/use-host-query", () => ({
  useHostQuery: () => ({
    data: { kind: "snapshot", chats: closedTask.rows },
    isError: false,
    fetchStatus: "idle",
  }),
}));
vi.mock("../task-card-status", () => ({ TaskCardStatus: () => null }));

beforeEach(() => {
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT, overrides: {} });
  useThreadReadStore.setState({ byChatId: {} });
  recordNegotiatedHostManifest(SESSION_HOST, {
    "epic.createChat": { major: 1, minor: 6 },
  });
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  resetNegotiatedManifests();
  closedTask.rows = [];
  useAgentActivityStore.setState({ byHost: new Map() });
  __resetHostNotificationsStoreForTests();
  act(() => {
    useAppLocalNotificationsStore.getState().reset();
    useAppLocalNotificationsStore.getState().deactivateIdentity();
  });
});

function renderCard(taskId: string): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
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
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

function warmBots(count: number): void {
  warmEpic(
    OPEN_TASK,
    Array.from({ length: count }, (_, index) =>
      chatProjection(`bot-${String(index + 1)}`, {
        title: `Bot ${String(index + 1)}`,
        chatKind: "bot",
        userId: OWNER,
        hostId: SESSION_HOST,
        createdAt: index + 1,
        updatedAt: 1,
      }),
    ),
  );
}

function reportActivity(
  turn: ReadonlyArray<string>,
  background: ReadonlyArray<string>,
): void {
  act(() => {
    useAgentActivityStore.setState((state) => {
      const next = new Map(state.byHost);
      next.set(SESSION_HOST, {
        servedBy: null,
        connectionStatus: "open",
        cloudSyncStatus: null,
        byEpic: new Map([
          [
            OPEN_TASK,
            {
              working: new Set([...turn, ...background]),
              turn: new Set(turn),
            },
          ],
        ]),
        stateFrameSeenThisEpoch: true,
        settled: true,
      });
      return { byHost: next };
    });
  });
}

function askApproval(chatId: string): void {
  act(() => {
    useHostNotificationsStore.getState().applySnapshot({
      attention: { entries: [], nextCursor: null },
      recent: {
        entries: [
          {
            id: `approval-${chatId}`,
            updatedAt: 10,
            readAt: null,
            kind: "approval.requested",
            sourceRef: `approval-${chatId}`,
            severity: "needs_action",
            outcome: null,
            resolvedAt: null,
            epicId: OPEN_TASK,
            chatId,
            payload: {
              kind: "approval",
              epicId: OPEN_TASK,
              chatId,
              chatTitle: "Bot",
              taskTitle: "Task",
              approvalId: `approval-${chatId}`,
            },
          },
        ],
        nextCursor: null,
      },
      summary: { unreadCount: 1, attentionCount: 0 },
    });
  });
}

function failChats(chatIds: ReadonlyArray<string>): void {
  act(() => {
    const local = useAppLocalNotificationsStore.getState();
    local.activateIdentity("viewer");
    for (const chatId of chatIds) {
      local.upsert({
        id: `failed-${chatId}`,
        originHostId: SESSION_HOST,
        updatedAt: 10,
        readAt: null,
        kind: "stream.transport.error",
        sourceRef: null,
        payload: { kind: "chat", epicId: OPEN_TASK, chatId },
        message: "The connection to the chat dropped",
        detail: null,
      });
    }
  });
}

function cardRows(): ReadonlyArray<HTMLElement> {
  return screen.getAllByTestId("task-hover-card-bot");
}

function nameOf(row: HTMLElement): string {
  return row.querySelector(".truncate")?.textContent ?? "";
}

describe("a bot's marks on the hover card of an open task", () => {
  it("draws bots that came ahead of the task's list as that will leave them", () => {
    const { listed } = warmEpicAhead(
      OPEN_TASK,
      ["bot-1", "bot-2"].map((chatId) =>
        rowAhead(chatId, { ownerUserId: OWNER, originHostId: SESSION_HOST }),
      ),
    );
    failChats(["bot-2"]);
    renderCard(OPEN_TASK);
    const drawnAhead = document.body.innerHTML;
    expect(cardRows().map(nameOf)).toEqual(["The bot-1", "The bot-2"]);

    listed();
    expect(document.body.innerHTML).toBe(drawnAhead);
  });

  it("says Working with Needs you and Failed beside it, with no count", () => {
    warmBots(1);
    reportActivity(["bot-1"], []);
    askApproval("bot-1");
    failChats(["bot-1"]);
    renderCard(OPEN_TASK);

    const [row] = cardRows();
    expect(onlyDrawn(row, "bot-activity-word").textContent).toBe("Working");
    expect(within(row).getByTestId("bot-needs-you-label").textContent).toBe(
      "Needs you: approve an action",
    );
    const ping = onlyDrawn(row, "bot-failed-ping");
    expect(ping.querySelector(".sr-only")?.textContent).toBe("Failed");
    // The ping's one is the only number: no count of bots, threads or workers.
    expect(ping.getAttribute("data-ping-count")).toBe("1");
    for (const testId of ["bot-activity-word", "bot-needs-you-label"]) {
      expect(onlyDrawn(row, testId).textContent).not.toMatch(/\d/);
    }
  });

  it("says Waiting for a bot that works only in the background, with Failed beside it", () => {
    warmBots(1);
    reportActivity([], ["bot-1"]);
    failChats(["bot-1"]);
    renderCard(OPEN_TASK);

    const [row] = cardRows();
    expect(onlyDrawn(row, "bot-activity-word").textContent).toBe("Waiting");
    expect(drawn(row, ".working-dots")).toHaveLength(0);
    expect(onlyDrawn(row, "bot-failed-ping")).toBeTruthy();
    expect(within(row).queryByTestId("bot-needs-you-label")).toBeNull();
  });

  it("says Idle for a bot nobody has looked at, and Replied with its time once it moved after being seen", () => {
    warmBots(2);
    useThreadReadStore.setState({
      byChatId: { "bot-2": { lastSeenAt: 0.5 } },
    });
    renderCard(OPEN_TASK);

    const words = cardRows().map((row) => activityWords(row));
    expect(words[0]).toBe("Idle");
    expect(words[1]).toMatch(/^Replied · \S+/);
  });
});

describe("a worker's failure on the hover card", () => {
  function warmWithWorkers(): void {
    const chat = (
      id: string,
      overrides: Parameters<typeof chatProjection>[1],
    ) =>
      chatProjection(id, {
        title: id,
        userId: OWNER,
        hostId: SESSION_HOST,
        updatedAt: 1,
        ...overrides,
      });
    warmEpic(OPEN_TASK, [
      chat("bot-1", { chatKind: "bot", title: "Bot 1" }),
      chat("thread-1", { chatKind: "thread", threadOf: "bot-1" }),
      chat("w-direct", { chatKind: "agent", parentId: "bot-1" }),
      chat("w-thread", { chatKind: "agent", parentId: "thread-1" }),
      chat("w-nested", { chatKind: "agent", parentId: "w-direct" }),
      chat("w-gone", { chatKind: "agent", parentId: "bot-1", archivedAt: 5 }),
    ]);
  }

  it.each(["w-direct", "w-nested"])(
    "says Failed on the bot for a failed direct worker %s, and not once it is read",
    (workerId) => {
      warmWithWorkers();
      failChats([workerId]);
      renderCard(OPEN_TASK);

      const [row] = cardRows();
      expect(drawnByTestId(row, "bot-failed-ping")).toHaveLength(1);

      act(() => {
        useAppLocalNotificationsStore
          .getState()
          .markAsRead(`failed-${workerId}`, 20);
      });
      expect(drawnByTestId(row, "bot-failed-ping")).toHaveLength(0);
    },
  );

  it("says no Failed on the bot for a failed worker under a thread", () => {
    warmWithWorkers();
    failChats(["w-thread"]);
    renderCard(OPEN_TASK);

    expect(drawnByTestId(cardRows()[0], "bot-failed-ping")).toHaveLength(0);
  });

  it("says no Failed for an archived worker's failure", () => {
    warmWithWorkers();
    failChats(["w-gone"]);
    renderCard(OPEN_TASK);

    expect(drawnByTestId(cardRows()[0], "bot-failed-ping")).toHaveLength(0);
  });
});

describe("the bots the hover card lists past four", () => {
  it("lists all four, in the order they come, while there are no more", () => {
    warmBots(4);
    reportActivity(["bot-4"], []);
    renderCard(OPEN_TASK);

    expect(cardRows().map(nameOf)).toEqual([
      "Bot 1",
      "Bot 2",
      "Bot 3",
      "Bot 4",
    ]);
    expect(screen.queryByText(/more bot/)).toBeNull();
  });

  it("picks Needs you, then Failed, then Working, then Waiting, then the rest, of five bots", () => {
    warmBots(6);
    reportActivity(["bot-3"], ["bot-4"]);
    askApproval("bot-5");
    failChats(["bot-6"]);
    renderCard(OPEN_TASK);

    expect(cardRows().map(nameOf)).toEqual([
      "Bot 5",
      "Bot 6",
      "Bot 3",
      "Bot 4",
    ]);
    expect(screen.getByText("2 more bots")).toBeTruthy();
  });

  it("ranks a bot that needs you and has failed with the ones that need you, ahead of one that has only failed", () => {
    warmBots(5);
    failChats(["bot-1", "bot-5"]);
    askApproval("bot-5");
    renderCard(OPEN_TASK);

    const names = cardRows().map(nameOf);
    expect(names.slice(0, 2)).toEqual(["Bot 5", "Bot 1"]);
    expect(screen.getByText("1 more bot")).toBeTruthy();
  });

  it("keeps the order bots came in among bots of one rank, and drops the later ones", () => {
    warmBots(6);
    reportActivity(["bot-2", "bot-4", "bot-5", "bot-6"], []);
    renderCard(OPEN_TASK);

    expect(cardRows().map(nameOf)).toEqual([
      "Bot 2",
      "Bot 4",
      "Bot 5",
      "Bot 6",
    ]);
  });
});

describe("the hover card of a task that is not open", () => {
  it("says each bot's resting word and no labels, since its computer has not said what it does", () => {
    closedTask.rows = [
      {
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
        chatKind: "bot",
      },
    ];

    renderCard(CLOSED_TASK);

    const [row] = cardRows();
    expect(onlyDrawn(row, "bot-activity-word").textContent).toMatch(/^Idle/);
    expect(within(row).queryByTestId("bot-needs-you-label")).toBeNull();
    expect(drawn(row, ".working-dots")).toHaveLength(0);
  });
});

describe("the hover card of an open task whose bot list has not answered", () => {
  function openStore() {
    const handle = getOpenEpicRegistry().peek(OPEN_TASK);
    if (handle === null) throw new Error("the task is not open");
    return handle.store;
  }

  beforeEach(() => {
    recordNegotiatedHostManifest(SESSION_HOST, {
      "epic.listChatRecords": { major: 1, minor: 0 },
    });
  });

  it("shows the loading rows, and says there are no bots only once the list answers", () => {
    warmBots(0);
    renderCard(OPEN_TASK);

    expect(screen.queryByText("No bots in this task yet.")).toBeNull();
    expect(screen.queryByTestId("task-hover-card-loading")).not.toBeNull();

    act(() => {
      openStore().setState({ chatRecordListAuthoritative: true });
    });

    expect(screen.queryByTestId("task-hover-card-loading")).toBeNull();
    expect(screen.queryByText("No bots in this task yet.")).not.toBeNull();
  });

  it("reads as unavailable when the list failed", () => {
    warmBots(0);
    renderCard(OPEN_TASK);

    act(() => {
      openStore().setState({ chatRecordListFailed: true });
    });

    expect(screen.queryByTestId("task-hover-card-loading")).toBeNull();
    expect(screen.queryByText("No bots in this task yet.")).toBeNull();
    expect(screen.queryByText("Unavailable right now")).not.toBeNull();
  });

  it("keeps saying there are no bots for a computer too old to give the list", () => {
    recordNegotiatedHostManifest(SESSION_HOST, {
      "epic.createChat": { major: 1, minor: 6 },
    });
    warmBots(0);
    renderCard(OPEN_TASK);

    act(() => {
      openStore().setState({ chatRecordListFailed: true });
    });

    expect(screen.queryByTestId("task-hover-card-loading")).toBeNull();
    expect(screen.queryByText("No bots in this task yet.")).not.toBeNull();
  });
});
