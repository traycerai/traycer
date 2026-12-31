import { Profiler, type ReactNode } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CourierWorkersProvider } from "@/components/courier/courier-workers";
import { useCourierWorkerLists } from "@/components/courier/courier-worker-lists";
import {
  CourierLineContext,
  CourierSkinContext,
} from "@/components/courier/courier-skin-context";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  createNotificationIndicatorsStore,
  NotificationIndicatorsContext,
} from "@/components/notifications/notification-indicator-context";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { __setAgentActivityStateForTests } from "@/stores/agent-activity-store";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import {
  selectCloudNotificationIndicatorProjection,
  type CloudIndicatorRow,
} from "@/stores/notifications/notification-indicator-state";
import {
  setWorkerListOpen,
  setWorkingAgentsOpen,
} from "@/stores/task-bots/working-agents-open-store";
import { workerListOpen } from "@/stores/task-bots/__tests__/worker-list-open-probe";

// What each host answers about its chats is the host's to say; the answers
// are given through the indicators below.
vi.mock("@/hooks/notifications/use-fleet-notification-indicators", () => ({
  useFleetNotificationIndicators: () => [],
}));

/**
 * The lists the bot's lower surfaces read, over a real open task: which chats
 * are its workers, which work or failed, and when its open list closes.
 */

const EPIC_ID = "epic-worker-lists";
const BOT = "bot";
const THREAD = "thread";
const HOST_A = "host-a";
const HOST_B = "host-b";

const indicators = createNotificationIndicatorsStore({ epics: {}, chats: {} });

function failedTurn(chatId: string, originHostId: string): CloudIndicatorRow {
  const id = `agent.stopped:${chatId}:5`;
  return {
    entryId: `${originHostId}:${id}`,
    originHostId,
    entry: {
      id,
      updatedAt: 5,
      readAt: null,
      kind: "agent.stopped",
      sourceRef: null,
      severity: "failure",
      outcome: "errored",
      epicId: EPIC_ID,
      chatId,
      payload: {
        kind: "chat",
        epicId: EPIC_ID,
        chatId,
        agentName: "Builder",
        taskTitle: "Task",
        outcome: "errored",
      },
    },
  };
}

/** The host answers: each of `rows` unread, as the feed derives them. */
function answer(rows: ReadonlyArray<CloudIndicatorRow>): void {
  const projection = selectCloudNotificationIndicatorProjection(
    Object.fromEntries(rows.map((row) => [row.entryId, row])),
    [EPIC_ID],
    ["w-a", "w-b", "w-thread", "w-local", "child", "archived-parent"],
  );
  act(() => {
    indicators.setState(
      { ...projection.aggregate, byOriginHostId: projection.byOriginHostId },
      true,
    );
  });
}

function activity(input: {
  readonly turn: ReadonlyArray<string>;
  readonly background: ReadonlyArray<string>;
}): void {
  act(() => {
    __setAgentActivityStateForTests(
      {
        [EPIC_ID]: {
          working: [...input.turn, ...input.background],
          turn: [...input.turn],
        },
      },
      "local",
      "connected",
    );
  });
}

function seed(): void {
  warmEpic(EPIC_ID, [
    chatProjection(BOT, { chatKind: "bot", hostId: HOST_A }),
    chatProjection("idle-bot", { chatKind: "bot", hostId: HOST_A }),
    chatProjection(THREAD, {
      chatKind: "thread",
      threadOf: BOT,
      hostId: HOST_A,
    }),
    chatProjection("w-a", { chatKind: "agent", parentId: BOT, hostId: HOST_A }),
    chatProjection("w-b", { chatKind: "agent", parentId: BOT, hostId: HOST_B }),
    chatProjection("w-thread", {
      chatKind: "agent",
      parentId: THREAD,
      hostId: HOST_A,
    }),
    chatProjection("w-local", {
      chatKind: "agent",
      parentId: BOT,
      hostId: HOST_A,
    }),
    chatProjection("archived-parent", {
      chatKind: "agent",
      parentId: BOT,
      hostId: HOST_A,
      archivedAt: 1,
    }),
    chatProjection("child", {
      chatKind: "agent",
      parentId: "archived-parent",
      hostId: HOST_A,
    }),
  ]);
}

function Probe(): ReactNode {
  const lists = useCourierWorkerLists();
  return (
    <>
      <output data-testid="working">
        {lists.working.map((worker) => worker.id).join(",")}
      </output>
      <output data-testid="failed">
        {lists.failed.map((worker) => worker.id).join(",")}
      </output>
    </>
  );
}

function renderListsWithLine(
  chatId: string,
  skin: boolean,
  line: boolean,
): { readonly unmount: () => void } {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  return render(
    <NotificationIndicatorsContext.Provider value={indicators}>
      <EpicSessionContext value={handle}>
        <CourierLineContext value={line}>
          <CourierSkinContext value={skin}>
            <CourierWorkersProvider epicId={EPIC_ID} chatId={chatId}>
              <Probe />
            </CourierWorkersProvider>
          </CourierSkinContext>
        </CourierLineContext>
      </EpicSessionContext>
    </NotificationIndicatorsContext.Provider>,
  );
}

function renderLists(
  chatId: string,
  skin: boolean,
): { readonly unmount: () => void } {
  return renderListsWithLine(chatId, skin, false);
}

const working = (): string => screen.getByTestId("working").textContent;
const failed = (): string => screen.getByTestId("failed").textContent;

beforeEach(() => {
  seed();
  activity({ turn: [], background: [] });
  answer([]);
  act(() => {
    useAppLocalNotificationsStore.getState().activateIdentity("viewer");
  });
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  setWorkerListOpen(EPIC_ID, BOT, null);
  setWorkerListOpen(EPIC_ID, THREAD, null);
  act(() => {
    useAppLocalNotificationsStore.getState().markAsRead("local-failure", 99);
  });
});

describe("a bot's worker lists", () => {
  it("count a worker of the bot's thread, in a turn first and then in the background", () => {
    activity({ turn: ["w-thread"], background: ["w-a"] });

    renderLists(BOT, true);

    expect(working()).toBe("w-thread,w-a");
    expect(failed()).toBe("");
  });

  it("read each worker's failure under its own host", () => {
    // Host A's failure of w-b's id is not w-b's, which lives on host B.
    answer([failedTurn("w-a", HOST_A), failedTurn("w-b", HOST_A)]);

    renderLists(BOT, true);

    expect(failed()).toBe("w-a");
  });

  it("count a failure of the worker's own host from a second host", () => {
    answer([failedTurn("w-a", HOST_A), failedTurn("w-b", HOST_B)]);

    renderLists(BOT, true);

    expect(failed().split(",").sort()).toEqual(["w-a", "w-b"]);
  });

  it("lists a descendant failure under an archived starter but excludes a failure on an archived worker", () => {
    answer([
      failedTurn("child", HOST_A),
      failedTurn("archived-parent", HOST_A),
    ]);

    renderLists(BOT, true);

    expect(failed()).toBe("child");
  });

  it("count a failure this app had on a worker's chat", () => {
    act(() => {
      useAppLocalNotificationsStore.getState().upsert({
        id: "local-failure",
        originHostId: HOST_A,
        updatedAt: 10,
        readAt: null,
        kind: "stream.transport.error",
        sourceRef: null,
        payload: { kind: "chat", epicId: EPIC_ID, chatId: "w-local" },
        message: "The connection to the chat dropped",
        detail: null,
      });
    });

    renderLists(BOT, true);

    expect(failed()).toBe("w-local");
  });

  it("keep a failed worker once the last working one stops", () => {
    answer([failedTurn("w-a", HOST_A)]);
    activity({ turn: ["w-a"], background: [] });
    renderLists(BOT, true);
    expect([working(), failed()]).toEqual(["w-a", "w-a"]);

    activity({ turn: [], background: [] });

    expect([working(), failed()]).toEqual(["", "w-a"]);
  });

  it("are empty when neither CourierLineContext nor the skin is active", () => {
    activity({ turn: ["w-a"], background: [] });
    answer([failedTurn("w-a", HOST_A)]);

    renderLists(BOT, false);

    expect([working(), failed()]).toEqual(["", ""]);
  });

  it("provide both lists when CourierLineContext is true with the skin off (Detailed view)", () => {
    activity({ turn: ["w-thread"], background: ["w-a"] });
    answer([failedTurn("w-a", HOST_A)]);

    renderListsWithLine(BOT, false, true);

    expect([working(), failed()]).toEqual(["w-thread,w-a", "w-a"]);
  });

  it("are a thread's own workers in the thread's chat", () => {
    activity({ turn: ["w-thread", "w-a"], background: [] });

    renderLists(THREAD, true);

    expect(working()).toBe("w-thread");
  });
});

describe("a bot's list left open while the bot was away", () => {
  it("stays closed when work starts again, after the workers stopped meanwhile", () => {
    activity({ turn: ["w-a"], background: [] });
    const first = renderLists(BOT, true);
    act(() => {
      setWorkerListOpen(EPIC_ID, BOT, "working");
    });
    first.unmount();

    activity({ turn: [], background: [] });
    renderLists(BOT, true);
    expect(workerListOpen(EPIC_ID, BOT)).toBeNull();

    activity({ turn: ["w-a"], background: [] });
    expect(workerListOpen(EPIC_ID, BOT)).toBeNull();
  });

  it("stays closed when a failure comes again, after it was cleared meanwhile", () => {
    answer([failedTurn("w-a", HOST_A)]);
    const first = renderLists(BOT, true);
    act(() => {
      setWorkerListOpen(EPIC_ID, BOT, "failed");
    });
    first.unmount();

    answer([]);
    renderLists(BOT, true);
    expect(workerListOpen(EPIC_ID, BOT)).toBeNull();

    answer([failedTurn("w-a", HOST_A)]);
    expect(workerListOpen(EPIC_ID, BOT)).toBeNull();
  });

  it("is kept when the bot comes back with its workers still working", () => {
    activity({ turn: ["w-a"], background: [] });
    const first = renderLists(BOT, true);
    act(() => {
      setWorkerListOpen(EPIC_ID, BOT, "working");
    });
    first.unmount();

    renderLists(BOT, true);

    expect(workerListOpen(EPIC_ID, BOT)).toBe("working");
  });
});

describe("a bot's open worker list", () => {
  it("closes when its count falls to zero, and stays closed when a worker starts again", () => {
    activity({ turn: ["w-a"], background: [] });
    renderLists(BOT, true);
    act(() => {
      setWorkerListOpen(EPIC_ID, BOT, "working");
    });

    activity({ turn: [], background: [] });
    expect(workerListOpen(EPIC_ID, BOT)).toBeNull();

    activity({ turn: ["w-a"], background: [] });
    expect(workerListOpen(EPIC_ID, BOT)).toBeNull();
  });

  it("stays open while it has no workers yet, and when they arrive", () => {
    setWorkingAgentsOpen(EPIC_ID, BOT, true);
    renderLists(BOT, true);
    expect(workerListOpen(EPIC_ID, BOT)).toBe("working");

    activity({ turn: ["w-a"], background: [] });

    expect(workerListOpen(EPIC_ID, BOT)).toBe("working");
  });

  it("is left alone when the other list empties", () => {
    answer([failedTurn("w-a", HOST_A)]);
    activity({ turn: ["w-b"], background: [] });
    renderLists(BOT, true);
    act(() => {
      setWorkerListOpen(EPIC_ID, BOT, "failed");
    });

    activity({ turn: [], background: [] });

    expect(workerListOpen(EPIC_ID, BOT)).toBe("failed");
  });
});

describe("the cost of a chat with nothing to list", () => {
  function renderCounted(chatId: string, skin: boolean): number[] {
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    const commits: number[] = [];
    render(
      <NotificationIndicatorsContext.Provider value={indicators}>
        <EpicSessionContext value={handle}>
          <CourierSkinContext value={skin}>
            <Profiler
              id="provider"
              onRender={() => {
                commits.push(1);
              }}
            >
              <CourierWorkersProvider epicId={EPIC_ID} chatId={chatId}>
                <Probe />
              </CourierWorkersProvider>
            </Profiler>
          </CourierSkinContext>
        </EpicSessionContext>
      </NotificationIndicatorsContext.Provider>,
    );
    return commits;
  }

  function unrelatedActivity(): void {
    activity({ turn: ["elsewhere-1"], background: [] });
    activity({ turn: ["elsewhere-1", "elsewhere-2"], background: [] });
    activity({ turn: [], background: ["elsewhere-2"] });
  }

  it("re-renders nothing when the task's activity changes, with the skin off", () => {
    const commits = renderCounted(BOT, false);
    commits.length = 0;

    unrelatedActivity();

    expect(commits).toHaveLength(0);
  });

  it("re-renders nothing when the task's activity changes, for a bot with no workers", () => {
    const commits = renderCounted("idle-bot", true);
    commits.length = 0;

    unrelatedActivity();

    expect(commits).toHaveLength(0);
  });

  it("does re-render for a bot with workers, so the count above can see a re-render", () => {
    const commits = renderCounted(BOT, true);
    commits.length = 0;

    activity({ turn: ["w-a"], background: [] });

    expect(commits.length).toBeGreaterThan(0);
  });
});
