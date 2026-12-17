import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useAgentActivityStore } from "@/stores/agent-activity-store";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import {
  __resetHostNotificationsStoreForTests,
  useHostNotificationsStore,
} from "@/stores/notifications/host-notifications-store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import { TaskFailedRead, TaskSummaryIdleLine } from "../task-summary-bots";
import { chatProjection, coolAllEpics, warmEpic } from "./warm-epic-fixture";

/**
 * What the selected Tasks-list row says of its task's bots: one winner, as it
 * always has, in the order needs you, working (in a turn or in the
 * background, with its workers' count), failed, then resting. The Bots panel's
 * three marks do not change it. A thread's marks and its workers' are its own
 * row's: the line leaves them out, and the task's Failed read still counts them.
 */

const TASK = "task-summary";
const HOST = "summary-host";

afterEach(() => {
  cleanup();
  coolAllEpics();
  useAgentActivityStore.setState({ byHost: new Map() });
  useThreadReadStore.setState({ byChatId: {} });
  __resetHostNotificationsStoreForTests();
  act(() => {
    useAppLocalNotificationsStore.getState().reset();
    useAppLocalNotificationsStore.getState().deactivateIdentity();
  });
});

function warm(workers: ReadonlyArray<string>): void {
  warmEpic(TASK, [
    chatProjection("bot", {
      title: "Bot",
      chatKind: "bot",
      hostId: HOST,
      updatedAt: 5,
    }),
    ...workers.map((id) =>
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

/** The bot with a thread, and a worker under the thread. */
function warmWithThread(): void {
  warmEpic(TASK, [
    chatProjection("bot", {
      title: "Bot",
      chatKind: "bot",
      hostId: HOST,
      updatedAt: 5,
    }),
    chatProjection("thread", {
      title: "Thread",
      chatKind: "thread",
      threadOf: "bot",
      hostId: HOST,
      updatedAt: 3,
    }),
    chatProjection("thread-worker", {
      title: "Thread worker",
      chatKind: "agent",
      parentId: "thread",
      hostId: HOST,
      updatedAt: 2,
    }),
  ]);
}

function report(
  turn: ReadonlyArray<string>,
  background: ReadonlyArray<string>,
): void {
  act(() => {
    useAgentActivityStore.setState((state) => {
      const next = new Map(state.byHost);
      next.set(HOST, {
        servedBy: null,
        connectionStatus: "open",
        cloudSyncStatus: null,
        byEpic: new Map([
          [
            TASK,
            {
              working: new Set([...turn, ...background]),
              turn: new Set(turn),
              doing: new Map<string, string>(),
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

function ask(chatId: string): void {
  act(() => {
    useHostNotificationsStore.getState().applySnapshot({
      attention: { entries: [], nextCursor: null },
      recent: {
        entries: [
          {
            id: "approval-1",
            updatedAt: 10,
            readAt: null,
            kind: "approval.requested",
            sourceRef: "approval-1",
            severity: "needs_action",
            outcome: null,
            resolvedAt: null,
            epicId: TASK,
            chatId,
            payload: {
              kind: "approval",
              epicId: TASK,
              chatId,
              chatTitle: "Bot",
              taskTitle: "Task",
              approvalId: "approval-1",
            },
          },
        ],
        nextCursor: null,
      },
      summary: { unreadCount: 1, attentionCount: 0 },
    });
  });
}

function fail(chatId: string): void {
  act(() => {
    const local = useAppLocalNotificationsStore.getState();
    local.activateIdentity("viewer");
    local.upsert({
      id: `failed-${chatId}`,
      originHostId: HOST,
      updatedAt: 10,
      readAt: null,
      kind: "stream.transport.error",
      sourceRef: null,
      payload: { kind: "chat", epicId: TASK, chatId },
      message: "The connection to the chat dropped",
      detail: null,
    });
  });
}

function line(): string {
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <TaskSummaryIdleLine taskId={TASK} fallbackAt={0} />
    </QueryClientProvider>,
  );
  return container.textContent;
}

describe("the selected row's line for the bot that moved last", () => {
  it("is Needs you with what it asks, over a bot that works and has failed", () => {
    warm(["w1"]);
    report(["bot", "w1"], []);
    ask("bot");
    fail("bot");

    expect(line()).toBe("Needs you · approve an action");
  });

  it("is Working with its workers in a turn, over Failed", () => {
    warm(["w1", "w2"]);
    report(["w1", "w2"], []);
    fail("bot");

    expect(line()).toBe("Working · 2 workers");
  });

  it("is Working, and not Waiting, for background work alone", () => {
    warm(["w1"]);
    report([], ["w1"]);

    expect(line()).toBe("Working · 1 worker");
    cleanup();
    report([], ["bot"]);
    expect(line()).toBe("Working");
  });

  it("is a bare Failed for a failed bot at rest", () => {
    warm([]);
    fail("bot");

    expect(line()).toBe("Failed");
  });

  it("is not Failed for a bot at rest whose worker alone failed, as before", () => {
    warm(["w1"]);
    fail("w1");

    expect(line()).toMatch(/^Idle \u00b7 \S+/);
    cleanup();

    fail("bot");
    expect(line()).toBe("Failed");
  });

  it("is Working with its workers, not Failed, for a worker that failed while others run", () => {
    warm(["w1", "w2"]);
    report(["w2"], []);
    fail("w1");

    expect(line()).toBe("Working \u00b7 1 worker");
  });

  it("is Idle with its time at rest, and Replied once it moved after being seen", () => {
    warm([]);
    expect(line()).toMatch(/^Idle · \S+/);
    cleanup();

    useThreadReadStore.setState({
      byChatId: { bot: { lastSeenAt: 1 } },
    });
    expect(line()).toMatch(/^Replied · \S+/);
  });
});

describe("a thread's failure on the selected row", () => {
  it.each(["thread", "thread-worker"])(
    "leaves the idle line at Idle for a failure of %s, and the task's Failed read says failed",
    (failedId) => {
      warmWithThread();
      fail(failedId);

      expect(line()).toMatch(/^Idle \u00b7 \S+/);
      cleanup();

      const { container } = render(
        <QueryClientProvider client={new QueryClient()}>
          <TaskFailedRead taskId={TASK} fallback={false}>
            {(failed) => (failed ? "task failed" : "task ok")}
          </TaskFailedRead>
        </QueryClientProvider>,
      );
      expect(container.textContent).toBe("task failed");
    },
  );

  it("leaves the task's Failed read false for a live worker of an archived thread whose failure is unread", () => {
    warmEpic(TASK, [
      chatProjection("bot", {
        title: "Bot",
        chatKind: "bot",
        hostId: HOST,
        updatedAt: 5,
      }),
      chatProjection("gone", {
        title: "Gone",
        chatKind: "thread",
        threadOf: "bot",
        hostId: HOST,
        archivedAt: 9,
        updatedAt: 3,
      }),
      chatProjection("gone-worker", {
        title: "Gone worker",
        chatKind: "agent",
        parentId: "gone",
        hostId: HOST,
        updatedAt: 2,
      }),
    ]);
    fail("gone-worker");

    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <TaskFailedRead taskId={TASK} fallback={false}>
          {(failed) => (failed ? "task failed" : "task ok")}
        </TaskFailedRead>
      </QueryClientProvider>,
    );
    expect(container.textContent).toBe("task ok");
  });
});
