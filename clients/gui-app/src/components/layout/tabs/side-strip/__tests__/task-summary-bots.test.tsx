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
import {
  TaskSummaryAgentCount,
  TaskSummaryIdleLine,
} from "../task-summary-bots";
import { chatProjection, coolAllEpics, warmEpic } from "./warm-epic-fixture";

/**
 * What the selected Tasks-list row says of its task's bots: one winner, as it
 * always has, in the order needs you, working (in a turn or in the
 * background, with its workers' count), failed, then resting. The Bots panel's
 * three marks do not change it.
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

function count(): string {
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <TaskSummaryAgentCount taskId={TASK} />
    </QueryClientProvider>,
  );
  return container.textContent;
}

describe("the selected row's worker count", () => {
  it.each([
    [["w1", "w2", "w3"], [], "3 workers"],
    [["w1"], [], "1 worker"],
    [["w1"], ["w2"], "2 workers"],
    [[], ["w1", "w2"], "2 workers"],
  ] as const)(
    "counts workers in a turn %j and in the background %j as %s",
    (turn, background, words) => {
      warm(["w1", "w2", "w3"]);
      report(turn, background);

      expect(count()).toBe(words);
    },
  );

  it("says only Working for a bot working with no worker under it", () => {
    warm(["w1"]);
    report(["bot"], []);

    expect(count()).toBe("Working");
  });

  it("counts none for a bot that needs the person, as before", () => {
    warm(["w1", "w2"]);
    report(["w1", "w2"], []);
    ask("bot");

    expect(count()).toBe("Working");
  });
});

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
