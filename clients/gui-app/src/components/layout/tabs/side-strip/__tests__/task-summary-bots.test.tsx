import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import {
  __resetHostNotificationsStoreForTests,
  useHostNotificationsStore,
} from "@/stores/notifications/host-notifications-store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import { botServiceEntry } from "@/stores/notifications/__tests__/bot-service-row-fixture";
import { seedRows } from "@/components/chat/__tests__/child-request-support";
import { RunnerHostContext } from "@/providers/runner-host-context";
import {
  __setHostAgentActivityStateForTests,
  useAgentActivityStore,
} from "@/stores/agent-activity-store";
import { ChatIndicatorFreshHostsContext } from "@/components/notifications/chat-indicator-fresh-hosts-context";
import {
  useLiveChatEpicIdsForEpics,
  useLiveChatHostIdsForEpics,
} from "@/lib/registries/epic-session-registry";
import { NO_DRAWN_FAILURES } from "../task-failures";
import { TaskFailedRead, TaskSummaryIdleLine } from "../task-summary-bots";
import {
  chatProjection,
  coolAllEpics,
  rowAhead,
  warmEpic,
  warmEpicAhead,
} from "./warm-epic-fixture";
import {
  BUYING_CASES,
  enterBuyingCase,
  leaveBuyingCase,
} from "../../../../../../__tests__/buying-cases";
import { createFakeRunnerHost } from "../../../../../../__tests__/create-fake-runner-host";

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

describe.each(BUYING_CASES)("a wait over credits on $name", (buyingCase) => {
  afterEach(leaveBuyingCase);

  it("is said on the selected row's line", () => {
    const runnerHost = createFakeRunnerHost({
      appStorefront: enterBuyingCase(buyingCase),
    });
    warm([]);
    seedRows([
      botServiceEntry({
        epicId: TASK,
        chatId: "bot",
        updatedAt: 10,
        stop: { cause: "credits", account: null },
      }),
    ]);

    const { container } = render(
      <RunnerHostContext value={runnerHost}>
        <QueryClientProvider client={new QueryClient()}>
          <TaskSummaryIdleLine taskId={TASK} fallbackAt={0} />
        </QueryClientProvider>
      </RunnerHostContext>,
    );

    expect(container.textContent).toBe(
      buyingCase.offer === "link"
        ? "Needs you · add credits"
        : "Needs you · out of credits",
    );
  });
});

it.each([
  { said: true, drawnFlag: "nothing" },
  { said: false, drawnFlag: "flag" },
])(
  "draws $drawnFlag for an uncounted flag when a drawn row says failed: $said",
  ({ said, drawnFlag }) => {
    const { container } = render(
      <TaskFailedRead
        taskId={TASK}
        fallback
        drawn={{ chats: NO_DRAWN_FAILURES.chats, said }}
      >
        {(failed) => {
          if (failed === null) return "nothing";
          return failed.counted ? "count" : "flag";
        }}
      </TaskFailedRead>,
    );

    expect(container.textContent).toBe(drawnFlag);
  },
);

it("does not rebuild the failed read for unrelated or own-host activity ticks", () => {
  warm(["worker"]);
  __setHostAgentActivityStateForTests(
    HOST,
    { [TASK]: { working: ["bot"], turn: ["bot"] } },
    "cloud",
    "connected",
  );

  let childRenders = 0;
  const { container } = render(
    <TaskFailedRead taskId={TASK} fallback={false} drawn={NO_DRAWN_FAILURES}>
      {(failed) => {
        childRenders += 1;
        return <span>{failed?.count ?? 0}</span>;
      }}
    </TaskFailedRead>,
  );
  expect(container.textContent).toBe("0");
  fail("worker");
  expect(container.textContent).toBe("1");
  const initialRenders = childRenders;

  act(() => {
    __setHostAgentActivityStateForTests(
      HOST,
      { [TASK]: { working: ["bot"], turn: ["bot"] } },
      "cloud",
      "connected",
    );
  });
  expect(childRenders).toBe(initialRenders);

  act(() => {
    __setHostAgentActivityStateForTests(
      "unrelated-host",
      { "another-task": { working: ["other"], turn: ["other"] } },
      "local",
      null,
    );
  });
  expect(childRenders).toBe(initialRenders);
});

describe("while the task's chats are drawn ahead of its own list of them", () => {
  const openAhead = () =>
    warmEpicAhead(
      TASK,
      ["bot", "other"].map((chatId) =>
        rowAhead(chatId, { originHostId: HOST }),
      ),
    );

  it("says of the bot that moved last what the list will leave it saying", () => {
    const { listed } = openAhead();
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <TaskSummaryIdleLine taskId={TASK} fallbackAt={Date.now()} />
      </QueryClientProvider>,
    );

    const before = container.textContent;
    expect(before).toMatch(/^Idle · \S+/);
    listed();
    expect(container.textContent).toBe(before);
  });

  it("says of no bot once the computer took them back", () => {
    const { say } = openAhead();
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <TaskSummaryIdleLine taskId={TASK} fallbackAt={Date.now()} />
      </QueryClientProvider>,
    );
    expect(container.textContent).toMatch(/^Idle · /);

    say("ended");
    expect(container.textContent).not.toContain("Idle");
  });

  it("counts the failed bots as the list will leave them counted", () => {
    const { listed } = openAhead();
    fail("bot");
    fail("other");
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <ChatIndicatorFreshHostsContext value={{ [HOST]: true }}>
          <TaskFailedRead taskId={TASK} fallback drawn={NO_DRAWN_FAILURES}>
            {(failed) => JSON.stringify(failed)}
          </TaskFailedRead>
        </ChatIndicatorFreshHostsContext>
      </QueryClientProvider>,
    );

    const before = container.textContent;
    expect(JSON.parse(before)).toEqual({ count: 2, counted: true });
    listed();
    expect(container.textContent).toBe(before);
  });

  it("has their computer asked for their marks as the list will leave it asked", () => {
    const { listed } = openAhead();
    const epicIds = [TASK];
    const { result } = renderHook(() => ({
      epics: useLiveChatEpicIdsForEpics(epicIds),
      hosts: useLiveChatHostIdsForEpics(epicIds),
    }));

    const before = result.current;
    expect(before).toEqual({
      epics: { bot: TASK, other: TASK },
      hosts: { bot: HOST, other: HOST },
    });
    listed();
    expect(result.current.epics).toBe(before.epics);
    expect(result.current.hosts).toBe(before.hosts);
  });
});
