/**
 * `useStripTaskAgents` reads the REAL open-epic registry (names, warmth), the
 * real activity store (tiers) and the strip's indicator context (waiting and
 * failed), the way `side-tab-hover-card.test.tsx` reads the first two.
 * `useStripTaskGroup` also reads the real notification feed, through the
 * strip's real needs-you scope.
 */
import type { ReactNode } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { NotificationIndicatorsProvider } from "@/components/notifications/notification-indicators-provider";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityStateForTests,
} from "@/stores/agent-activity-store";
import {
  DEFAULT_ARRANGEMENT,
  type HighlightUnread,
} from "@/lib/layout/layout-arrangement";
import { useLayoutStore } from "@/stores/layout/layout-store";
import type { SurfaceNotificationIndicators } from "@/stores/notifications/notification-indicator-state";
import { useHostNotificationsStore } from "@/stores/notifications/host-notifications-store";
import type { HostNotificationEntryV23 } from "@traycer/protocol/host/notifications/contracts";
import { StripNeedsYouScope } from "../strip-needs-you-scope";
import { useTaskNeedsYouCountAlone } from "../task-needs-you-counts";
import { useStripTaskAgents } from "../strip-task-agents";
import { useStripTaskGroup } from "../strip-task-group";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import { epicTab, tabItem } from "./strip-sections-fixture";
import {
  chatProjection,
  coolAllEpics,
  rowAhead,
  updateWarmEpicChat,
  warmEpic,
  warmEpicAhead,
  warmEpicBeforeList,
} from "./warm-epic-fixture";

const NO_FLAGS = {
  pendingApproval: false,
  pendingInterview: false,
  pendingFork: false,
  unreadFailure: false,
  unreadDone: false,
  unreadCount: 0,
  unreadWorthReading: false,
};

function wrapperOf(chats: SurfaceNotificationIndicators["chats"]) {
  return function Wrapper(props: { readonly children: ReactNode }): ReactNode {
    return (
      <NotificationIndicatorsProvider indicators={{ epics: {}, chats }}>
        {props.children}
      </NotificationIndicatorsProvider>
    );
  };
}

afterEach(() => {
  cleanup();
  coolAllEpics();
  __resetAgentActivityStoreForTests();
  useAppLocalNotificationsStore.getState().resetForTests();
  useHostNotificationsStore.getState().reset();
  useLayoutStore.setState(useLayoutStore.getInitialState(), true);
});

/** An approval waiting on the person, as the host's feed files it. */
function approvalEntry(
  epicId: string,
  chatId: string,
  createdAt: number,
): HostNotificationEntryV23 {
  const approvalId = `approval-${chatId}`;
  return {
    id: approvalId,
    updatedAt: createdAt,
    readAt: null,
    kind: "approval.requested",
    sourceRef: approvalId,
    severity: "needs_action",
    outcome: null,
    resolvedAt: null,
    epicId,
    chatId,
    payload: {
      kind: "approval",
      epicId,
      chatId,
      chatTitle: "Deploy agent",
      taskTitle: "Task",
      approvalId,
    },
  };
}

describe("useStripTaskAgents", () => {
  it("names a warm task's live agents: needs you, failed, running (latest first), background", () => {
    warmEpic("epic-warm", [
      chatProjection("approval", { title: "Needs approval", updatedAt: 10 }),
      chatProjection("reply", { title: "Needs an answer", updatedAt: 15 }),
      chatProjection("failed", { title: "Crashed", updatedAt: 20 }),
      chatProjection("turn-new", { title: "Newest turn", updatedAt: 90 }),
      chatProjection("turn-old", { title: "", updatedAt: 40 }),
      chatProjection("background", { title: "Watcher", updatedAt: 50 }),
      chatProjection("done", { title: "Finished", updatedAt: 60 }),
      chatProjection("idle", { title: "Idle", updatedAt: 70 }),
    ]);
    __setAgentActivityStateForTests(
      {
        "epic-warm": {
          working: ["turn-new", "turn-old", "background"],
          turn: ["turn-new", "turn-old"],
        },
      },
      "local",
      "connected",
    );

    const { result } = renderHook(() => useStripTaskAgents("epic-warm"), {
      wrapper: wrapperOf({
        approval: { ...NO_FLAGS, pendingApproval: true },
        reply: { ...NO_FLAGS, pendingInterview: true },
        failed: { ...NO_FLAGS, unreadFailure: true },
        done: { ...NO_FLAGS, unreadDone: true },
      }),
    });

    expect(result.current.warm).toBe(true);
    expect(
      result.current.agents.map(({ id, title, status, since }) => ({
        id,
        title,
        status,
        since,
      })),
    ).toEqual([
      // No prompt is loaded for them, so no wait is known: no time.
      { id: "approval", title: "Needs approval", status: "waiting", since: 0 },
      { id: "reply", title: "Needs an answer", status: "waiting", since: 0 },
      { id: "failed", title: "Crashed", status: "failed", since: 20 },
      { id: "turn-new", title: "Newest turn", status: "turn", since: 90 },
      { id: "turn-old", title: null, status: "turn", since: 40 },
      { id: "background", title: "Watcher", status: "background", since: 50 },
    ]);
  });

  it("orders running workers by run start even after an older one is touched", () => {
    warmEpic("epic-run-order", [
      chatProjection("old-run", { updatedAt: 400 }),
      chatProjection("new-run", { updatedAt: 300 }),
    ]);
    const working = ["old-run", "new-run"];
    __setAgentActivityStateForTests(
      {
        "epic-run-order": {
          working,
          turn: working,
          since: { "old-run": 10, "new-run": 20 },
        },
      },
      "cloud",
      "connected",
    );
    const { result } = renderHook(() => useStripTaskAgents("epic-run-order"), {
      wrapper: wrapperOf({}),
    });
    expect(
      result.current.agents.map(({ id, since }) => ({ id, since })),
    ).toEqual([
      { id: "new-run", since: 20 },
      { id: "old-run", since: 10 },
    ]);
  });

  it("lists a bot once for its running worker, under the bot's name", () => {
    warmEpic("epic-worker", [
      chatProjection("bot", { title: "Builder", updatedAt: 10 }),
      chatProjection("worker", {
        title: "Fix the tests",
        parentId: "bot",
        updatedAt: 30,
      }),
    ]);
    __setAgentActivityStateForTests(
      { "epic-worker": { working: ["worker"], turn: ["worker"] } },
      "local",
      "connected",
    );

    const { result } = renderHook(() => useStripTaskAgents("epic-worker"), {
      wrapper: wrapperOf({}),
    });

    expect(
      result.current.agents.map(({ id, title, status, since }) => ({
        id,
        title,
        status,
        since,
      })),
    ).toEqual([{ id: "bot", title: "Builder", status: "turn", since: 30 }]);
  });

  it("reads a waiting bot's marks across its worker in a turn", () => {
    warmEpic("epic-bot-marks", [
      chatProjection("bot", { title: "Builder" }),
      chatProjection("worker", { parentId: "bot" }),
    ]);
    __setAgentActivityStateForTests(
      { "epic-bot-marks": { working: ["worker"], turn: ["worker"] } },
      "local",
      "connected",
    );

    const { result } = renderHook(() => useStripTaskAgents("epic-bot-marks"), {
      wrapper: wrapperOf({ bot: { ...NO_FLAGS, pendingInterview: true } }),
    });

    expect(
      result.current.agents.map(({ id, marks }) => ({ id, marks })),
    ).toEqual([
      {
        id: "bot",
        marks: { activity: "working", needsYou: "reply", failed: false },
      },
    ]);
  });

  it("opens the waiting worker from its bot's row", () => {
    warmEpic("epic-worker-waits", [
      chatProjection("bot", { title: "Builder" }),
      chatProjection("worker", { parentId: "bot" }),
    ]);

    const { result } = renderHook(
      () => useStripTaskAgents("epic-worker-waits"),
      {
        wrapper: wrapperOf({ worker: { ...NO_FLAGS, pendingApproval: true } }),
      },
    );

    expect(
      result.current.agents.map(({ id, status, openId }) => ({
        id,
        status,
        openId,
      })),
    ).toEqual([{ id: "bot", status: "waiting", openId: "worker" }]);
  });

  it("marks a row failed when only its worker failed", () => {
    warmEpic("epic-worker-failed", [
      chatProjection("bot", { title: "Builder" }),
      chatProjection("worker", { parentId: "bot" }),
    ]);

    const { result } = renderHook(
      () => useStripTaskAgents("epic-worker-failed"),
      {
        wrapper: wrapperOf({
          bot: { ...NO_FLAGS, pendingInterview: true },
          worker: { ...NO_FLAGS, unreadFailure: true },
        }),
      },
    );

    expect(
      result.current.agents.map(({ id, status, marks }) => ({
        id,
        status,
        failed: marks.failed,
      })),
    ).toEqual([{ id: "bot", status: "waiting", failed: true }]);
  });

  it("marks a running bot failed while its failed turn is unread", () => {
    warmEpic("epic-failed-turn-running", [
      chatProjection("bot", { title: "Builder" }),
    ]);
    __setAgentActivityStateForTests(
      { "epic-failed-turn-running": { working: ["bot"], turn: ["bot"] } },
      "local",
      "connected",
    );

    const { result } = renderHook(
      () => useStripTaskAgents("epic-failed-turn-running"),
      {
        wrapper: wrapperOf({
          bot: {
            ...NO_FLAGS,
            // The host's failed turn, which reads as a terminal failure.
            unreadFailure: true,
          },
        }),
      },
    );

    expect(
      result.current.agents.map(({ id, status, marks }) => ({
        id,
        status,
        failed: marks.failed,
      })),
    ).toEqual([{ id: "bot", status: "turn", failed: true }]);
  });

  it("leaves an archived worker's failure, and its own worker's, off every row", () => {
    warmEpic("epic-archived-worker", [
      chatProjection("bot", { title: "Builder" }),
      chatProjection("archived", { parentId: "bot", archivedAt: 1 }),
      chatProjection("under-archived", { parentId: "archived" }),
    ]);

    const { result } = renderHook(
      () => useStripTaskAgents("epic-archived-worker"),
      {
        wrapper: wrapperOf({
          bot: { ...NO_FLAGS, pendingInterview: true },
          archived: { ...NO_FLAGS, unreadFailure: true },
          "under-archived": { ...NO_FLAGS, unreadFailure: true },
        }),
      },
    );

    expect(
      result.current.agents.map(({ id, status, marks }) => ({
        id,
        status,
        failed: marks.failed,
      })),
    ).toEqual([{ id: "bot", status: "waiting", failed: false }]);
  });

  it("gives an archived bot with an unread failure no row beside a live bot", () => {
    warmEpic("epic-archived-bot", [
      chatProjection("live", {}),
      chatProjection("archived", { chatKind: "bot", archivedAt: 1 }),
    ]);

    const { result } = renderHook(
      () => useStripTaskAgents("epic-archived-bot"),
      {
        wrapper: wrapperOf({
          live: { ...NO_FLAGS, unreadFailure: true },
          archived: { ...NO_FLAGS, unreadFailure: true },
        }),
      },
    );

    expect(result.current.agents.map(({ id }) => id)).toEqual(["live"]);
  });

  it("leaves a worker its own row while the chat above it is not settled", () => {
    warmEpic("epic-unsettled", [
      chatProjection("parent", {
        parentId: "not-arrived",
        parentKind: "unconfirmed",
      }),
      chatProjection("worker", { parentId: "parent" }),
    ]);
    __setAgentActivityStateForTests(
      { "epic-unsettled": { working: ["worker"], turn: ["worker"] } },
      "local",
      "connected",
    );

    const { result } = renderHook(() => useStripTaskAgents("epic-unsettled"), {
      wrapper: wrapperOf({}),
    });

    expect(result.current.agents.map(({ id }) => id)).toEqual(["worker"]);
  });

  it("moves a worker onto its parent's row once the parent settles", () => {
    warmEpic("epic-settles", [
      chatProjection("parent", {
        parentId: "not-arrived",
        parentKind: "unconfirmed",
      }),
      chatProjection("worker", { parentId: "parent" }),
    ]);
    __setAgentActivityStateForTests(
      { "epic-settles": { working: ["worker"], turn: ["worker"] } },
      "local",
      "connected",
    );
    const { result } = renderHook(() => useStripTaskAgents("epic-settles"), {
      wrapper: wrapperOf({}),
    });
    expect(result.current.agents.map(({ id }) => id)).toEqual(["worker"]);

    // Only the parent's record changes: no activity or notification does.
    updateWarmEpicChat("epic-settles", chatProjection("parent", {}));

    expect(result.current.agents.map(({ id }) => id)).toEqual(["parent"]);
  });

  it("lists an artifact chat's running worker on the artifact chat's row", () => {
    warmEpic("epic-artifact-chat", [
      chatProjection("artifact-chat", {
        parentId: "artifact-1",
        parentKind: "artifact",
      }),
      chatProjection("worker", { parentId: "artifact-chat" }),
    ]);
    __setAgentActivityStateForTests(
      { "epic-artifact-chat": { working: ["worker"], turn: ["worker"] } },
      "local",
      "connected",
    );

    const { result } = renderHook(
      () => useStripTaskAgents("epic-artifact-chat"),
      { wrapper: wrapperOf({}) },
    );

    expect(result.current.agents.map(({ id }) => id)).toEqual([
      "artifact-chat",
    ]);
  });

  it("says a thread is waiting for its worker's prompt, and leaves the bot's row", () => {
    warmEpic("epic-thread-worker", [
      chatProjection("bot", { title: "Builder", updatedAt: 10 }),
      chatProjection("thread", {
        title: "Release",
        parentId: "bot",
        threadOf: "bot",
        updatedAt: 20,
      }),
      chatProjection("worker", {
        title: "Publish",
        parentId: "thread",
        updatedAt: 30,
      }),
    ]);
    __setAgentActivityStateForTests(
      {
        "epic-thread-worker": {
          working: ["bot", "thread"],
          turn: ["bot", "thread"],
        },
      },
      "local",
      "connected",
    );

    const { result } = renderHook(
      () => useStripTaskAgents("epic-thread-worker"),
      {
        wrapper: wrapperOf({
          worker: { ...NO_FLAGS, pendingApproval: true },
        }),
      },
    );

    expect(
      result.current.agents.map(({ id, status }) => ({ id, status })),
    ).toEqual([
      { id: "thread", status: "waiting" },
      { id: "bot", status: "turn" },
    ]);
  });

  it("marks a running agent's skippable message unread only while All updates is chosen", () => {
    warmEpic("epic-warm", [chatProjection("turn", { title: "Running" })]);
    __setAgentActivityStateForTests(
      { "epic-warm": { working: ["turn"], turn: ["turn"] } },
      "local",
      "connected",
    );
    const { result } = renderHook(() => useStripTaskAgents("epic-warm"), {
      wrapper: wrapperOf({ turn: { ...NO_FLAGS, unreadDone: true } }),
    });
    const highlight = (highlightUnread: HighlightUnread) => {
      act(() => {
        const { arrangement, setArrangement } = useLayoutStore.getState();
        setArrangement({ ...arrangement, highlightUnread });
      });
    };
    const unread = () => result.current.agents.map((agent) => agent.unread);

    expect(unread()).toEqual([true]);
    highlight("worth-reading");
    expect(unread()).toEqual([false]);
    highlight("all");
    expect(unread()).toEqual([true]);
  });

  it("is cold with no agents while the activity plane says the task is busy", () => {
    __setAgentActivityStateForTests(
      { "epic-cold": { working: ["agent-1"], turn: ["agent-1"] } },
      "local",
      "connected",
    );

    const { result } = renderHook(() => useStripTaskAgents("epic-cold"), {
      wrapper: wrapperOf({}),
    });

    expect(result.current).toEqual({
      warm: false,
      agents: [],
      unlistedWork: true,
    });
  });

  it("is warm with no agents when nothing in the task is live", () => {
    warmEpic("epic-idle", [chatProjection("idle", { title: "Idle" })]);

    const { result } = renderHook(() => useStripTaskAgents("epic-idle"), {
      wrapper: wrapperOf({}),
    });

    expect(result.current).toEqual({
      warm: true,
      agents: [],
      unlistedWork: false,
    });
  });

  it("reports work no row lists: a working agent the task's session holds no chat for", () => {
    warmEpic("epic-unlisted", [chatProjection("bot", { title: "Builder" })]);
    __setAgentActivityStateForTests(
      {
        "epic-unlisted": {
          working: ["bot", "elsewhere"],
          turn: ["bot", "elsewhere"],
        },
      },
      "local",
      "connected",
    );

    const { result } = renderHook(() => useStripTaskAgents("epic-unlisted"), {
      wrapper: wrapperOf({}),
    });

    expect(result.current.agents.map(({ id }) => id)).toEqual(["bot"]);
    expect(result.current.unlistedWork).toBe(true);
  });
});

/**
 * The bots-view strip's group for a warm task, with these approvals filed, and
 * the count its task row would read.
 */
function renderGroup(
  epicId: string,
  approvals: ReadonlyArray<HostNotificationEntryV23>,
  chats: SurfaceNotificationIndicators["chats"],
) {
  useLayoutStore.setState({
    arrangement: {
      ...DEFAULT_ARRANGEMENT,
      tabStripPlacement: "left",
      sideTabView: "bots",
    },
  });
  useHostNotificationsStore.getState().applySnapshot({
    attention: { entries: approvals, nextCursor: null },
    recent: { entries: approvals, nextCursor: null },
    summary: {
      unreadCount: approvals.length,
      attentionCount: approvals.length,
    },
  });
  const Indicators = wrapperOf(chats);
  const tab = epicTab(epicId);
  const item = tabItem(tab);
  const controller = {
    headerItemIds: [item.id],
    layoutItems: [item],
    tabs: [tab],
  };

  return renderHook(
    () => ({
      group: useStripTaskGroup(tab, true, null, "chevron"),
      taskCount: useTaskNeedsYouCountAlone(epicId),
    }),
    {
      wrapper: (props: { readonly children: ReactNode }) => (
        <Indicators>
          <StripNeedsYouScope controller={controller}>
            {props.children}
          </StripNeedsYouScope>
        </Indicators>
      ),
    },
  );
}

describe("while the task's chats are drawn ahead of its own list of them", () => {
  const EPIC = "epic-ahead";
  const ROWS = [
    rowAhead("builder", { updatedAt: 40 }),
    rowAhead("failed", { updatedAt: 30 }),
    rowAhead("untitled", { title: "", updatedAt: 20 }),
    rowAhead("thread", {
      chatKind: "thread",
      threadOf: "builder",
      parentChatId: "builder",
      parentKind: "chat",
    }),
    rowAhead("worker", {
      chatKind: "agent",
      parentChatId: "thread",
      parentKind: "chat",
    }),
    rowAhead("helper", {
      chatKind: "agent",
      parentChatId: "builder",
      parentKind: "chat",
      updatedAt: 10,
    }),
    rowAhead("gone", { archived: true, archivedAt: 1 }),
  ];

  it("puts a late failure above a working bot from another computer", () => {
    const away = { originHostId: "other-host", origin: "foreign" } as const;
    const rows = [
      rowAhead("here", {}),
      rowAhead("working", { ...away, updatedAt: 30 }),
    ];
    const { listed } = warmEpicBeforeList(EPIC, rows, [
      ...rows,
      rowAhead("failed", { ...away, updatedAt: 20 }),
    ]);
    __setAgentActivityStateForTests(
      { [EPIC]: { working: ["working"], turn: ["working"] } },
      "local",
      "connected",
    );
    const { result } = renderGroup(EPIC, [], {
      failed: { ...NO_FLAGS, unreadFailure: true },
    });
    const agents = () => result.current.group?.rows.map(({ agent }) => agent);
    const before = agents();
    expect(before?.map(({ id }) => id)).toEqual(["working"]);
    listed();
    expect(agents()).toEqual([
      expect.objectContaining({ id: "failed", status: "failed" }),
      ...(before ?? []),
    ]);
  });

  it("nests, names and counts them as the list will leave them", () => {
    const { listed } = warmEpicAhead(EPIC, ROWS);
    __setAgentActivityStateForTests(
      { [EPIC]: { working: ["untitled", "helper"], turn: ["untitled"] } },
      "local",
      "connected",
    );
    const { result } = renderGroup(
      EPIC,
      [
        approvalEntry(EPIC, "builder", 2_000),
        approvalEntry(EPIC, "worker", 1_000),
      ],
      {
        failed: { ...NO_FLAGS, unreadFailure: true },
        gone: { ...NO_FLAGS, unreadFailure: true },
      },
    );

    const before = result.current;
    expect(
      before.group?.rows.map(({ agent, prompt }) => ({
        id: agent.id,
        openId: agent.openId,
        title: agent.title,
        titleKind: agent.titleKind,
        status: agent.status,
        since: agent.since,
        prompt: prompt?.feedId,
      })),
    ).toEqual([
      {
        id: "builder",
        openId: "builder",
        title: "The builder",
        titleKind: "bot",
        status: "waiting",
        since: 2_000,
        prompt: "host:approval-builder",
      },
      {
        id: "thread",
        openId: "worker",
        title: "The thread",
        titleKind: "thread",
        status: "waiting",
        since: 1_000,
        prompt: "host:approval-worker",
      },
      {
        id: "failed",
        openId: "failed",
        title: "The failed",
        titleKind: "bot",
        status: "failed",
        since: 30,
      },
      {
        id: "untitled",
        openId: "untitled",
        title: null,
        titleKind: "bot",
        status: "turn",
        since: 20,
      },
    ]);
    expect(before.taskCount).toBe(2);
    expect(before.group?.says).toEqual({
      needsYou: 2,
      needsYouSaid: true,
      failed: { chats: new Set(["failed"]), said: true },
      working: true,
    });

    listed();
    expect(result.current).toEqual(before);
  });

  it("nests none of them once the computer took them back", () => {
    const { say } = warmEpicAhead(EPIC, ROWS);
    const { result } = renderGroup(EPIC, [], {
      failed: { ...NO_FLAGS, unreadFailure: true },
    });
    expect(result.current.group?.rows).toHaveLength(1);

    say("ended");
    expect(result.current.group?.rows ?? []).toEqual([]);
  });
});

describe("useStripTaskGroup", () => {
  it("gives a waiting bot's row its own prompt, not its worker's listed first", () => {
    warmEpic("epic-two-prompts", [
      chatProjection("bot", { title: "Builder" }),
      chatProjection("worker", { parentId: "bot" }),
    ]);

    const { result } = renderGroup(
      "epic-two-prompts",
      [
        approvalEntry("epic-two-prompts", "worker", 2_000),
        approvalEntry("epic-two-prompts", "bot", 1_000),
      ],
      {},
    );

    expect(
      result.current.group?.rows.map(({ agent, prompt }) => ({
        id: agent.id,
        prompt: prompt?.feedId,
      })),
    ).toEqual([{ id: "bot", prompt: "host:approval-bot" }]);
  });

  it("gives a row the prompt of the worker it opens when two were filed together", () => {
    // The row waits on the worker its chats list first; the feed breaks the
    // prompts' tie by id, which lists the other worker's first.
    warmEpic("epic-tied-prompts", [
      chatProjection("bot", { title: "Builder" }),
      chatProjection("worker-b", { parentId: "bot" }),
      chatProjection("worker-a", { parentId: "bot" }),
    ]);

    const { result } = renderGroup(
      "epic-tied-prompts",
      [
        approvalEntry("epic-tied-prompts", "worker-a", 2_000),
        approvalEntry("epic-tied-prompts", "worker-b", 2_000),
      ],
      {},
    );

    expect(
      result.current.group?.rows.map(({ agent, prompt }) => ({
        id: agent.id,
        openId: agent.openId,
        prompt: prompt?.feedId,
      })),
    ).toEqual([
      { id: "bot", openId: "worker-b", prompt: "host:approval-worker-b" },
    ]);
  });

  it("marks a row that waits on a filed prompt failed for its unread failure too", () => {
    warmEpic("epic-waiting-failed", [
      chatProjection("bot", { title: "Builder" }),
    ]);

    const { result } = renderGroup(
      "epic-waiting-failed",
      [approvalEntry("epic-waiting-failed", "bot", 1_000)],
      {},
    );
    // A dropped connection: a failure that is not a terminal's ending.
    act(() => {
      const local = useAppLocalNotificationsStore.getState();
      local.activateIdentity("viewer");
      local.upsert({
        id: "failed-bot",
        originHostId: "host-a",
        updatedAt: 10,
        readAt: null,
        kind: "stream.transport.error",
        sourceRef: null,
        payload: { kind: "chat", epicId: "epic-waiting-failed", chatId: "bot" },
        message: "The connection to the chat dropped",
        detail: null,
      });
    });

    expect(
      result.current.group?.rows.map(({ agent }) => ({
        id: agent.id,
        status: agent.status,
        failed: agent.marks.failed,
      })),
    ).toEqual([{ id: "bot", status: "waiting", failed: true }]);
  });

  it("counts a row that says Needs you for its worker's prompt once", () => {
    warmEpic("epic-worker-prompt", [
      chatProjection("bot", { title: "Builder" }),
      chatProjection("worker", { parentId: "bot" }),
    ]);

    const { result } = renderGroup(
      "epic-worker-prompt",
      [approvalEntry("epic-worker-prompt", "worker", 2_000)],
      {},
    );

    expect(
      result.current.group?.rows.map(({ agent }) => ({
        id: agent.id,
        needsYou: agent.marks.needsYou,
      })),
    ).toEqual([{ id: "bot", needsYou: "approval" }]);
    expect(result.current.group?.says.needsYou).toBe(1);
  });

  it("counts a bot's own prompt and its worker's as one conversation", () => {
    warmEpic("epic-bot-and-worker-prompts", [
      chatProjection("bot", { title: "Builder" }),
      chatProjection("worker", { parentId: "bot" }),
    ]);

    const { result } = renderGroup(
      "epic-bot-and-worker-prompts",
      [
        approvalEntry("epic-bot-and-worker-prompts", "bot", 1_000),
        approvalEntry("epic-bot-and-worker-prompts", "worker", 2_000),
      ],
      {},
    );

    expect(result.current.group?.rows.map(({ agent }) => agent.id)).toEqual([
      "bot",
    ]);
    expect(result.current.group?.says.needsYou).toBe(1);
  });

  it("leaves a hidden bot its count when an artifact chat's row is drawn ahead of it", () => {
    const bots = [1, 2, 3, 4, 5].map((n) => `bot-${n}`);
    warmEpic("epic-artifact-chat-waits", [
      ...bots.map((id) => chatProjection(id, {})),
      chatProjection("artifact-chat", {
        parentId: "artifact-1",
        parentKind: "artifact",
      }),
      chatProjection("worker", { parentId: "artifact-chat" }),
    ]);

    // Latest first: the artifact chat's row leads and bot-5 is past the cut.
    const { result } = renderGroup(
      "epic-artifact-chat-waits",
      [
        approvalEntry("epic-artifact-chat-waits", "worker", 10_000),
        ...bots.map((id, index) =>
          approvalEntry("epic-artifact-chat-waits", id, 5_000 - index),
        ),
      ],
      {},
    );

    expect(result.current.group?.rows.map(({ agent }) => agent.id)).toEqual([
      "artifact-chat",
      ...bots.slice(0, 4),
    ]);
    expect(result.current.group?.more).toBe(1);
    // The task counts its five bots, not the artifact chat's request.
    expect(result.current.taskCount).toBe(5);
    expect(result.current.group?.says.needsYou).toBe(4);
  });

  it("says the chats of the drawn rows that show a failure, not of every drawn row", () => {
    warmEpic("epic-artifact-chat-failed", [
      chatProjection("bot", { title: "Builder", updatedAt: 20 }),
      chatProjection("artifact-chat", {
        parentId: "artifact-1",
        parentKind: "artifact",
        updatedAt: 10,
      }),
      chatProjection("worker", { parentId: "artifact-chat" }),
      chatProjection("running", { title: "Watcher", updatedAt: 5 }),
    ]);
    __setAgentActivityStateForTests(
      {
        "epic-artifact-chat-failed": {
          working: ["running"],
          turn: ["running"],
        },
      },
      "local",
      "connected",
    );

    const { result } = renderGroup("epic-artifact-chat-failed", [], {
      bot: { ...NO_FLAGS, unreadFailure: true },
      worker: { ...NO_FLAGS, unreadFailure: true },
    });

    expect(
      result.current.group?.rows.map(({ agent }) => ({
        id: agent.id,
        failed: agent.marks.failed,
      })),
    ).toEqual([
      { id: "bot", failed: true },
      { id: "artifact-chat", failed: true },
      { id: "running", failed: false },
    ]);
    expect(result.current.group?.says.failed).toEqual({
      chats: new Set(["bot", "artifact-chat"]),
      said: true,
    });
  });
});
