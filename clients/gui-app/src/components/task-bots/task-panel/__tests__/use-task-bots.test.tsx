/**
 * What the task panel reads from its hooks. The bot line, read through
 * `useOpenTaskBots` over a real open-epic session: a bot reads Failed exactly
 * while a classic chat with its id and host would show its failure, from
 * indicator answers derived from feed rows and their read state as the app
 * derives them, and from the app's own failures. And what it marks as in
 * front: the tiles on screen, which on the phone layout are the one or two
 * tiles the phone shows.
 */
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { HostNotificationEntryV23 } from "@traycer/protocol/host/notifications/contracts";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { disposeAllChatSessions } from "@/lib/registries/chat-session-registry";
import {
  holdChatSession,
  pendingApproval,
} from "@/stores/chats/test-support/held-chat-session";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { findPaneByRole } from "@/stores/epics/canvas/tile-tree";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { noteChangedRows } from "@/stores/epics/open-epic/runtime/changed-rows";
import {
  EMPTY_CHATS_SLICE,
  type ChatProjection,
} from "@/stores/epics/open-epic/types";
import {
  __resetHostNotificationsStoreForTests,
  useHostNotificationsStore,
} from "@/stores/notifications/host-notifications-store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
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
  __resetAgentActivityStoreForTests,
  __setHostAgentActivityStateForTests,
  getEpicAgentActivity,
} from "@/stores/agent-activity-store";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import {
  chatFailureKey,
  selectCloudNotificationIndicatorProjection,
  type CloudIndicatorRow,
} from "@/stores/notifications/notification-indicator-state";
import { botActivityParts, botStateWord } from "../task-thread-state";
import {
  archivedTaskBots,
  botGroup,
  taskChatRowOf,
  type TaskBotSummary,
  type TaskBotState,
  type TaskChatRow,
} from "../task-bots-model";
import {
  useArchivedTaskBots,
  useFrontBotChatId,
  useInFrontOnCanvas,
  useOpenTaskFailedCount,
  useOpenTaskAgentsOutsideBots,
  useOpenTaskBotAgents,
  useOpenTaskBots,
  useOpenTaskBotSummaries,
  useOpenTaskChatRows,
  useTaskChatFailures,
} from "../use-task-bots";

const viewport = vi.hoisted(() => ({
  isMobile: false,
  /** How many tiles the phone's width has room for. */
  tilesThatFit: 1,
}));

vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  useIsMobileViewport: () => viewport.isMobile,
  useIsMobileViewportWhen: (enabled: boolean) => enabled && viewport.isMobile,
}));

vi.mock("@/hooks/ui/use-installed-app-level2-form", () => ({
  useInstalledAppTileForm: (openTiles: number) => ({
    level2: "bar",
    tiles: Math.min(openTiles, viewport.tilesThatFit),
  }),
  useInstalledAppTileFormWhen: (openTiles: number, enabled: boolean) =>
    enabled
      ? {
          level2: "bar",
          tiles: Math.min(openTiles, viewport.tilesThatFit),
        }
      : null,
}));

const EPIC_ID = "epic-bots";
const CHAT_ID = "c-bot";

function approvalEntry(approvalId: string): HostNotificationEntryV23 {
  return {
    id: approvalId,
    updatedAt: 10,
    readAt: null,
    kind: "approval.requested",
    sourceRef: approvalId,
    severity: "needs_action",
    outcome: null,
    resolvedAt: null,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    payload: {
      kind: "approval",
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      chatTitle: "Builder",
      taskTitle: "Task",
      approvalId,
    },
  };
}

function seedFeed(entries: ReadonlyArray<HostNotificationEntryV23>): void {
  act(() => {
    useHostNotificationsStore.getState().applySnapshot({
      attention: { entries: [], nextCursor: null },
      recent: { entries: [...entries], nextCursor: null },
      summary: {
        unreadCount: entries.filter((entry) => entry.readAt === null).length,
        attentionCount: 0,
      },
    });
  });
}

function renderBots(): { readonly needsYou: () => string | null } {
  warmEpic(EPIC_ID, [
    chatProjection(CHAT_ID, {
      title: "Builder",
      parentId: null,
      chatKind: "bot",
      updatedAt: 1,
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  function Session(props: { readonly children: ReactNode }): ReactNode {
    return (
      <EpicSessionContext.Provider value={handle}>
        {props.children}
      </EpicSessionContext.Provider>
    );
  }
  const { result } = renderHook(() => useOpenTaskBots(EPIC_ID), {
    wrapper: Session,
  });
  return {
    needsYou: () => {
      const bot = result.current.find(
        (candidate) => candidate.chat.id === CHAT_ID,
      );
      if (bot === undefined) throw new Error(`${CHAT_ID} is not a bot`);
      return bot.state.needsYou;
    },
  };
}

afterEach(() => {
  cleanup();
  disposeAllChatSessions();
  coolAllEpics();
  __resetAgentActivityStoreForTests();
  __resetHostNotificationsStoreForTests();
  useThreadReadStore.setState({ byViewer: {}, byChatId: {} });
});

describe("the panel's bot line", () => {
  it("a bot whose live session holds a pending approval reads Needs you with no notification", () => {
    const { needsYou } = renderBots();

    holdChatSession({
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      connectionStatus: "open",
      pendingApprovals: [pendingApproval("approval-1")],
    });

    expect(needsYou()).toBe("approval");
  });

  it("a bot whose approval was answered elsewhere stops reading Needs you once its live session holds none", () => {
    const { needsYou } = renderBots();
    seedFeed([approvalEntry("approval-1")]);
    expect(needsYou()).toBe("approval");

    holdChatSession({
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      connectionStatus: "open",
      pendingApprovals: [],
    });

    expect(needsYou()).toBeNull();
  });
});

const HOST_A = "host-a";
const HOST_B = "host-b";
const OTHER_BOT_ID = "c-bot-2";
const THREAD_ID = "c-thread";
const WORKER_ID = "c-worker";
const HOSTLESS_WORKER_ID = "c-worker-hostless";

/** How a turn of `chatId` on `originHostId` ended, as the feed holds it. */
function turnEnded(input: {
  readonly chatId: string;
  readonly originHostId: string;
  readonly at: number;
  readonly outcome: "errored" | "completed";
  readonly readAt: number | null;
}): CloudIndicatorRow {
  const id = `agent.stopped:${input.chatId}:${String(input.at)}`;
  return {
    entryId: `${input.originHostId}:${id}`,
    originHostId: input.originHostId,
    entry: {
      id,
      updatedAt: input.at,
      readAt: input.readAt,
      kind: "agent.stopped",
      sourceRef: null,
      severity: input.outcome === "errored" ? "failure" : "done",
      outcome: input.outcome,
      epicId: EPIC_ID,
      chatId: input.chatId,
      payload: {
        kind: "chat",
        epicId: EPIC_ID,
        chatId: input.chatId,
        agentName: "Builder",
        taskTitle: "Task",
        outcome: input.outcome,
      },
    },
  };
}

/** The indicators the bot rows read, as a provider holds them. */
const indicators = createNotificationIndicatorsStore({ epics: {}, chats: {} });

/** The indicator answers `rows` give, derived as the app derives them. */
function answer(rows: ReadonlyArray<CloudIndicatorRow>): void {
  const projection = selectCloudNotificationIndicatorProjection(
    Object.fromEntries(rows.map((row) => [row.entryId, row])),
    [EPIC_ID],
    [CHAT_ID, OTHER_BOT_ID, THREAD_ID, WORKER_ID, HOSTLESS_WORKER_ID],
  );
  act(() => {
    indicators.setState(
      { ...projection.aggregate, byOriginHostId: projection.byOriginHostId },
      true,
    );
  });
}

function bot(id: string, hostId: string) {
  return chatProjection(id, {
    title: "Builder",
    parentId: null,
    chatKind: "bot",
    hostId,
    updatedAt: 1,
  });
}

function renderTask(chats: Parameters<typeof warmEpic>[1]): {
  readonly bots: () => ReadonlyArray<TaskBotSummary>;
  readonly handle: OpenEpicStoreHandle;
  readonly mountAnotherBots: () => () => ReadonlyArray<TaskBotSummary>;
  readonly stateOf: (chatId: string) => TaskBotState;
} {
  warmEpic(EPIC_ID, chats);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  function Session(props: { readonly children: ReactNode }): ReactNode {
    return (
      <NotificationIndicatorsContext.Provider value={indicators}>
        <EpicSessionContext.Provider value={handle}>
          {props.children}
        </EpicSessionContext.Provider>
      </NotificationIndicatorsContext.Provider>
    );
  }
  const { result } = renderHook(() => useOpenTaskBots(EPIC_ID), {
    wrapper: Session,
  });
  return {
    bots: () => result.current,
    handle,
    mountAnotherBots: () => {
      const { result: other } = renderHook(() => useOpenTaskBots(EPIC_ID), {
        wrapper: Session,
      });
      return () => other.current;
    },
    stateOf: (chatId) => {
      const found = result.current.find(
        (candidate) => candidate.chat.id === chatId,
      );
      if (found === undefined) throw new Error(`${chatId} is not a bot`);
      return found.state;
    },
  };
}

it("updates archived rows as an unchecked chat and its parent resolve", () => {
  const chatId = "archived-with-unresolved-parent";
  const ownerUserId = "owner-a";
  warmEpic(EPIC_ID, [
    chatProjection(chatId, {
      title: "Archived helper",
      parentId: "missing-parent",
      parentKind: "chat",
      userId: ownerUserId,
      archivedAt: 7,
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  const unchecked = {
    runId: 1,
    quiet: false,
    outcome: "done" as const,
    reason: null,
    kindlessAreUpdating: false,
    chatCreateReadiness: "ready" as const,
    uncheckedChatIds: [{ chatId, ownerUserId, reason: "no-evidence" as const }],
    setAsideChatIds: [],
    counts: { labelled: 0, unchecked: 1, setAside: 0, waiting: 0 },
  };
  act(() => {
    handle.store.setState((state) => ({
      chatMigration: { ...state.chatMigration, result: unchecked },
    }));
  });
  const chatsBefore = handle.store.getState().chats;
  const { result } = renderHook(() => useArchivedTaskBots(true), {
    wrapper: ({ children }: { readonly children: ReactNode }) => (
      <EpicSessionContext.Provider value={handle}>
        {children}
      </EpicSessionContext.Provider>
    ),
  });
  expect(result.current.map((bot) => bot.chat.id)).toEqual([chatId]);

  act(() => {
    handle.store.setState((state) => ({
      chatMigration: {
        ...state.chatMigration,
        result: { ...unchecked, uncheckedChatIds: [] },
      },
    }));
  });
  expect(handle.store.getState().chats).toBe(chatsBefore);
  expect(result.current.map((bot) => bot.chat.id)).toEqual([chatId]);

  act(() => {
    handle.store.setState((state) => ({
      chats: {
        ...state.chats,
        allIds: [...state.chats.allIds, "missing-parent"],
        byId: {
          ...state.chats.byId,
          "missing-parent": chatProjection("missing-parent", {
            chatKind: "bot",
            userId: ownerUserId,
          }),
        },
      },
    }));
  });
  expect(result.current).toEqual([]);
});

describe("a bot's Failed, read as a classic chat reads its failure", () => {
  afterEach(() => {
    act(() => {
      indicators.setState({ epics: {}, chats: {} }, true);
      useAppLocalNotificationsStore.getState().reset();
      useAppLocalNotificationsStore.getState().deactivateIdentity();
    });
  });

  it("does not add per-task Map entries for empty tasks sharing the empty rows", () => {
    const taskIds = Array.from(
      { length: 20 },
      (_, index) => `empty-task-cache-${index}`,
    );
    const mapSet = vi.spyOn(Map.prototype, "set");
    const weakMapSetDescriptor = Object.getOwnPropertyDescriptor(
      WeakMap.prototype,
      "set",
    );
    const originalWeakMapSet = weakMapSetDescriptor?.value as (
      this: WeakMap<object, unknown>,
      key: object,
      value: unknown,
    ) => unknown;
    const weakMapSetCalls: Array<{ readonly value: unknown }> = [];
    Object.defineProperty(WeakMap.prototype, "set", {
      configurable: true,
      writable: true,
      value: function <Key extends object, Value>(
        this: WeakMap<Key, Value>,
        key: Key,
        value: Value,
      ): WeakMap<Key, Value> {
        weakMapSetCalls.push({ value });
        Reflect.apply(originalWeakMapSet, this, [key, value]);
        return this;
      },
    });
    let sharedRows: ReadonlyArray<TaskChatRow> | null = null;
    try {
      for (const taskId of taskIds) {
        warmEpic(taskId, []);
        const handle = __getOpenEpicRegistryForTests().peek(taskId);
        if (handle === null) throw new Error(`${taskId} is not warm`);
        handle.store.setState({ chats: EMPTY_CHATS_SLICE });
        mapSet.mockClear();
        weakMapSetCalls.length = 0;
        function Session(props: { readonly children: ReactNode }): ReactNode {
          return (
            <NotificationIndicatorsContext.Provider value={indicators}>
              <EpicSessionContext.Provider value={handle}>
                {props.children}
              </EpicSessionContext.Provider>
            </NotificationIndicatorsContext.Provider>
          );
        }
        const { result, unmount } = renderHook(
          () => {
            const rows = useOpenTaskChatRows();
            const bots = useOpenTaskBots(taskId);
            const botAgents = useOpenTaskBotAgents(taskId, bots);
            const outsideAgents = useOpenTaskAgentsOutsideBots(
              taskId,
              botAgents,
            );
            return { rows, bots, botAgents, outsideAgents };
          },
          { wrapper: Session },
        );
        const { rows } = result.current;
        expect(result.current.bots).toEqual([]);
        expect(result.current.botAgents).toEqual([]);
        expect(result.current.outsideAgents).toEqual([]);
        if (sharedRows === null) {
          sharedRows = rows;
        } else {
          expect(rows).toBe(sharedRows);
        }
        const taskCacheWrites = mapSet.mock.calls.filter(
          ([key]) => key === taskId,
        );
        expect(taskCacheWrites).toHaveLength(0);
        const cachedTaskDerivations = weakMapSetCalls.filter(({ value }) => {
          if (
            typeof value !== "object" ||
            value === null ||
            !("inputs" in value)
          ) {
            return false;
          }
          const inputs = value.inputs;
          return Array.isArray(inputs) && inputs.includes(EMPTY_CHATS_SLICE);
        });
        expect(cachedTaskDerivations).toHaveLength(0);
        unmount();
        coolAllEpics();
      }
    } finally {
      mapSet.mockRestore();
      if (weakMapSetDescriptor !== undefined) {
        Object.defineProperty(WeakMap.prototype, "set", weakMapSetDescriptor);
      }
    }
  });

  it("keeps a late failure subscriber's map through unrelated indicator snapshots", () => {
    const chats = [taskChatRowOf(bot(CHAT_ID, HOST_A), {})];
    function FailureScope(props: { readonly children: ReactNode }): ReactNode {
      return (
        <NotificationIndicatorsContext.Provider value={indicators}>
          {props.children}
        </NotificationIndicatorsContext.Provider>
      );
    }

    act(() => {
      useAppLocalNotificationsStore.getState().activateIdentity("user-1");
      useAppLocalNotificationsStore.getState().upsert({
        id: "task-chat-failure",
        originHostId: HOST_A,
        updatedAt: 1,
        readAt: null,
        kind: "host.error",
        sourceRef: null,
        payload: { kind: "chat", epicId: EPIC_ID, chatId: CHAT_ID },
        message: "Task chat failed",
        detail: null,
      });
    });

    const first = renderHook(() => useTaskChatFailures(EPIC_ID, chats), {
      wrapper: FailureScope,
    });
    const firstAnswer = first.result.current;
    expect(firstAnswer.get(chatFailureKey(HOST_A, CHAT_ID))).toBe(true);

    act(() => {
      useAppLocalNotificationsStore.getState().upsert({
        id: "unrelated-task-failure",
        originHostId: HOST_A,
        updatedAt: 2,
        readAt: null,
        kind: "host.error",
        sourceRef: null,
        payload: { kind: "epic", epicId: "another-task" },
        message: "Unrelated failure",
        detail: null,
      });
    });
    expect(first.result.current).toBe(firstAnswer);

    const unrelatedProjection = selectCloudNotificationIndicatorProjection(
      {},
      ["another-epic"],
      ["another-chat"],
    );
    act(() => {
      indicators.setState(
        {
          ...unrelatedProjection.aggregate,
          byOriginHostId: unrelatedProjection.byOriginHostId,
        },
        true,
      );
    });
    expect(first.result.current).toBe(firstAnswer);

    const late = renderHook(() => useTaskChatFailures(EPIC_ID, chats), {
      wrapper: FailureScope,
    });
    expect(late.result.current).toBe(firstAnswer);
  });

  it("gives a late failure subscriber the same map when a local failure matches a host failure", () => {
    const chats = [taskChatRowOf(bot(CHAT_ID, HOST_A), {})];
    function FailureScope(props: { readonly children: ReactNode }): ReactNode {
      return (
        <NotificationIndicatorsContext.Provider value={indicators}>
          {props.children}
        </NotificationIndicatorsContext.Provider>
      );
    }

    answer([
      turnEnded({
        chatId: CHAT_ID,
        originHostId: HOST_A,
        at: 10,
        outcome: "errored",
        readAt: null,
      }),
    ]);

    const first = renderHook(() => useTaskChatFailures(EPIC_ID, chats), {
      wrapper: FailureScope,
    });
    const firstAnswer = first.result.current;
    expect(firstAnswer.get(chatFailureKey(HOST_A, CHAT_ID))).toBe(true);

    act(() => {
      useAppLocalNotificationsStore.getState().activateIdentity("user-1");
      useAppLocalNotificationsStore.getState().upsert({
        id: "task-chat-failure",
        originHostId: HOST_A,
        updatedAt: 1,
        readAt: null,
        kind: "host.error",
        sourceRef: null,
        payload: { kind: "chat", epicId: EPIC_ID, chatId: CHAT_ID },
        message: "Task chat failed",
        detail: null,
      });
    });

    expect(first.result.current).toBe(firstAnswer);

    const late = renderHook(() => useTaskChatFailures(EPIC_ID, chats), {
      wrapper: FailureScope,
    });
    expect(late.result.current).toBe(firstAnswer);
  });

  it("reads Failed beside its resting word for an unread failed turn of the bot's chat", () => {
    const { stateOf } = renderTask([bot(CHAT_ID, HOST_A)]);
    answer([
      turnEnded({
        chatId: CHAT_ID,
        originHostId: HOST_A,
        at: 10,
        outcome: "errored",
        readAt: null,
      }),
    ]);

    const state = stateOf(CHAT_ID);
    expect(state).toMatchObject({
      activity: "idle",
      needsYou: null,
      failed: true,
    });
    const row = taskChatRowOf(bot(CHAT_ID, HOST_A), {});
    const readState = useThreadReadStore.getState();
    expect(botActivityParts(state, row, false, Date.now()).word).toBe("Idle");
    expect(botStateWord(state, row, readState, Date.now())).toMatch(/^Idle/);
  });

  it("keeps the task bot answer when an unrelated local notification arrives", () => {
    const task = renderTask([bot(CHAT_ID, HOST_A)]);
    const before = task.bots();

    act(() => {
      useAppLocalNotificationsStore.getState().activateIdentity("user-1");
      useAppLocalNotificationsStore.getState().upsert({
        id: "unrelated-notification",
        originHostId: HOST_A,
        updatedAt: 2,
        readAt: null,
        kind: "host.error",
        sourceRef: null,
        payload: { kind: "epic", epicId: "another-epic" },
        message: "Unrelated failure",
        detail: null,
      });
    });

    expect(task.bots()).toBe(before);
  });

  it("shares the unchanged bot answer across hook instances", () => {
    const task = renderTask([bot(CHAT_ID, HOST_A)]);
    const first = task.bots();

    const lateBots = task.mountAnotherBots();
    expect(lateBots()).toBe(first);
  });

  it("shares bot summaries as chats arrive and an approval appears and clears", () => {
    const task = renderTask([]);
    const secondBots = task.mountAnotherBots();
    expect(task.bots()).toEqual([]);
    expect(secondBots()).toEqual([]);

    const liveBot = bot(CHAT_ID, HOST_A);
    act(() => {
      task.handle.store.setState({
        chats: { allIds: [liveBot.id], byId: { [liveBot.id]: liveBot } },
      });
    });

    const populated = task.bots();
    expect(task.stateOf(CHAT_ID).needsYou).toBeNull();
    expect(secondBots()).toBe(populated);

    seedFeed([approvalEntry("approval-1")]);
    const withPrompt = task.bots();
    expect(task.stateOf(CHAT_ID).needsYou).toBe("approval");
    expect(withPrompt).not.toBe(populated);
    expect(secondBots()).toBe(withPrompt);

    seedFeed([]);
    const cleared = task.bots();
    expect(task.stateOf(CHAT_ID).needsYou).toBeNull();
    expect(cleared).not.toBe(withPrompt);
    expect(secondBots()).toBe(cleared);
  });

  it("keeps every other bot's summary when one chat is renamed", () => {
    const renamed = bot(CHAT_ID, HOST_A);
    const task = renderTask([renamed, bot(OTHER_BOT_ID, HOST_A)]);
    const [first, second] = task.bots();

    act(() => {
      task.handle.store.setState(({ chats }) => ({
        chats: {
          ...chats,
          byId: { ...chats.byId, [CHAT_ID]: { ...renamed, title: "Renamed" } },
        },
      }));
    });

    const after = task.bots();
    expect(after[0]).not.toBe(first);
    expect(after[0].chat.title).toBe("Renamed");
    expect(after[1]).toBe(second);
  });

  it("reads the renamed chat's row alone when the change names it", () => {
    const task = renderTask([bot(CHAT_ID, HOST_A), bot(OTHER_BOT_ID, HOST_A)]);
    const [, second] = task.bots();
    const change = (row: Partial<ChatProjection>): void => {
      act(() => {
        task.handle.store.setState(({ chats }) => {
          const byId = {
            ...chats.byId,
            [CHAT_ID]: { ...chats.byId[CHAT_ID], ...row },
          };
          noteChangedRows(byId, chats.byId, [CHAT_ID]);
          return { chats: { ...chats, byId } };
        });
      });
    };

    change({ title: "Renamed" });
    const renamed = task.bots();
    expect(renamed.map((entry) => entry.chat.title)).toEqual([
      "Renamed",
      second.chat.title,
    ]);
    expect(renamed[1]).toBe(second);

    // Nothing the list reads changed.
    change({ title: "Renamed" });
    expect(task.bots()).toBe(renamed);

    change({ hostId: HOST_B });
    expect(task.bots()[0].chat.hostId).toBe(HOST_B);
    expect(task.bots()[1]).toBe(second);
  });

  it("ignores doing and awaiting reply changes but responds to working changes", () => {
    const writeActivity = (
      working: string[],
      turn: string[],
      awaitingReplies: string[],
      doing: string,
    ) => {
      __setHostAgentActivityStateForTests(
        HOST_A,
        {
          [EPIC_ID]: {
            working,
            turn,
            awaitingReplies,
            doing: { [CHAT_ID]: doing },
          },
        },
        "local",
        null,
      );
    };
    writeActivity([CHAT_ID], [CHAT_ID], [], "Starting");
    const task = renderTask([bot(CHAT_ID, HOST_A)]);
    const bots = task.bots();

    act(() => {
      writeActivity([CHAT_ID], [CHAT_ID], [], "Reading");
    });
    expect(task.bots()).toBe(bots);

    act(() => {
      writeActivity([CHAT_ID], [CHAT_ID], [CHAT_ID], "Reading");
    });
    expect(task.bots()).toBe(bots);

    act(() => {
      writeActivity([], [], [CHAT_ID], "");
    });
    expect(task.stateOf(CHAT_ID).activity).toBe("idle");
  });

  it("shares merged activity and summaries while two hosts report the same runs", () => {
    const frame = (
      hostId: string,
      working: string[],
      otherTaskAgent: string,
      awaitingReplies: string[],
    ) => {
      act(() => {
        __setHostAgentActivityStateForTests(
          hostId,
          {
            [EPIC_ID]: { working, turn: working, awaitingReplies },
            "another-task": { working: [otherTaskAgent], turn: [] },
          },
          "local",
          null,
        );
      });
    };
    frame(HOST_A, [CHAT_ID], "other-a", []);
    frame(HOST_B, [OTHER_BOT_ID], "other-b", []);
    const task = renderTask([bot(CHAT_ID, HOST_A), bot(OTHER_BOT_ID, HOST_B)]);
    const bots = task.bots();
    const merged = getEpicAgentActivity(EPIC_ID);
    expect(merged.working).toEqual(new Set([CHAT_ID, OTHER_BOT_ID]));

    frame(HOST_A, [CHAT_ID], "changed-a", []);
    expect(getEpicAgentActivity(EPIC_ID)).toBe(merged);
    expect(task.bots()).toBe(bots);
    frame(HOST_B, [OTHER_BOT_ID], "changed-b", []);
    expect(getEpicAgentActivity(EPIC_ID)).toBe(merged);
    expect(task.bots()).toBe(bots);

    frame(HOST_A, [CHAT_ID, OTHER_BOT_ID], "changed-a", []);
    expect(getEpicAgentActivity(EPIC_ID)).toBe(merged);
    expect(task.bots()).toBe(bots);
    frame(HOST_B, [OTHER_BOT_ID], "changed-b", [OTHER_BOT_ID]);
    const waiting = getEpicAgentActivity(EPIC_ID);
    expect(waiting.awaitingReplies?.has(OTHER_BOT_ID)).toBe(true);
    expect(waiting.working).toBe(merged.working);
    expect(waiting.turn).toBe(merged.turn);
    expect(task.bots()).toBe(bots);

    frame(HOST_A, [], "changed-a", []);
    expect(task.stateOf(CHAT_ID).activity).toBe("idle");
    expect(task.stateOf(OTHER_BOT_ID).activity).toBe("working");
  });

  it("does not, once that failure is read", () => {
    const { stateOf } = renderTask([bot(CHAT_ID, HOST_A)]);
    answer([
      turnEnded({
        chatId: CHAT_ID,
        originHostId: HOST_A,
        at: 10,
        outcome: "errored",
        readAt: 15,
      }),
    ]);

    expect(stateOf(CHAT_ID)).toMatchObject({
      activity: "idle",
      needsYou: null,
      failed: false,
    });
  });

  it("does not, once a newer turn completes", () => {
    const { stateOf } = renderTask([bot(CHAT_ID, HOST_A)]);
    const failure = turnEnded({
      chatId: CHAT_ID,
      originHostId: HOST_A,
      at: 10,
      outcome: "errored",
      readAt: null,
    });
    answer([failure]);
    expect(stateOf(CHAT_ID)).toMatchObject({
      activity: "idle",
      needsYou: null,
      failed: true,
    });

    answer([
      failure,
      turnEnded({
        chatId: CHAT_ID,
        originHostId: HOST_A,
        at: 20,
        outcome: "completed",
        readAt: null,
      }),
    ]);
    expect(stateOf(CHAT_ID)).toMatchObject({
      activity: "idle",
      needsYou: null,
      failed: false,
    });
  });

  it("keeps Failed for an unread failed turn of a thread on the thread, while keeping the task failed", () => {
    const { bots, handle, stateOf } = renderTask([
      bot(CHAT_ID, HOST_A),
      chatProjection(THREAD_ID, {
        title: "A thread",
        chatKind: "thread",
        threadOf: CHAT_ID,
        hostId: HOST_A,
        updatedAt: 2,
      }),
    ]);
    answer([
      turnEnded({
        chatId: THREAD_ID,
        originHostId: HOST_A,
        at: 10,
        outcome: "errored",
        readAt: null,
      }),
    ]);

    expect(stateOf(CHAT_ID)).toMatchObject({
      activity: "idle",
      needsYou: null,
      failed: false,
    });
    expect(bots()[0].threads[0]).toMatchObject({
      failed: true,
      failedHostIds: [HOST_A],
    });
    const { result: taskFailedCount } = renderHook(
      () => useOpenTaskFailedCount(EPIC_ID),
      {
        wrapper: (props: { readonly children: ReactNode }) => (
          <NotificationIndicatorsContext.Provider value={indicators}>
            <EpicSessionContext.Provider value={handle}>
              {props.children}
            </EpicSessionContext.Provider>
          </NotificationIndicatorsContext.Provider>
        ),
      },
    );
    expect(taskFailedCount.current).toBe(1);
  });

  it("reads Working and Failed together while a newer turn runs", () => {
    const { stateOf } = renderTask([bot(CHAT_ID, HOST_A)]);
    answer([
      turnEnded({
        chatId: CHAT_ID,
        originHostId: HOST_A,
        at: 10,
        outcome: "errored",
        readAt: null,
      }),
    ]);
    act(() => {
      __setHostAgentActivityStateForTests(
        HOST_A,
        { [EPIC_ID]: { working: [CHAT_ID], turn: [CHAT_ID] } },
        "local",
        null,
      );
    });

    expect(stateOf(CHAT_ID)).toMatchObject({
      activity: "working",
      failed: true,
    });
  });

  it("leaves only the other of two failed bots Failed once one's failure is read", () => {
    const { stateOf } = renderTask([
      bot(CHAT_ID, HOST_A),
      bot(OTHER_BOT_ID, HOST_A),
    ]);
    const failed = (chatId: string, readAt: number | null) =>
      turnEnded({
        chatId,
        originHostId: HOST_A,
        at: 10,
        outcome: "errored",
        readAt,
      });
    answer([failed(CHAT_ID, null), failed(OTHER_BOT_ID, null)]);
    expect(stateOf(CHAT_ID)).toMatchObject({
      activity: "idle",
      needsYou: null,
      failed: true,
    });
    expect(stateOf(OTHER_BOT_ID)).toMatchObject({
      activity: "idle",
      needsYou: null,
      failed: true,
    });

    answer([failed(CHAT_ID, 15), failed(OTHER_BOT_ID, null)]);
    expect(stateOf(CHAT_ID)).toMatchObject({
      activity: "idle",
      needsYou: null,
      failed: false,
    });
    expect(stateOf(OTHER_BOT_ID)).toMatchObject({
      activity: "idle",
      needsYou: null,
      failed: true,
    });
  });

  it("reads Failed only for the bot served by the host whose chat of that id failed", () => {
    const failure = turnEnded({
      chatId: CHAT_ID,
      originHostId: HOST_A,
      at: 10,
      outcome: "errored",
      readAt: null,
    });
    const onA = renderTask([bot(CHAT_ID, HOST_A)]);
    answer([failure]);
    expect(onA.stateOf(CHAT_ID)).toMatchObject({
      activity: "idle",
      needsYou: null,
      failed: true,
    });
    cleanup();
    coolAllEpics();

    const onB = renderTask([bot(CHAT_ID, HOST_B)]);
    answer([failure]);
    expect(onB.stateOf(CHAT_ID)).toMatchObject({
      activity: "idle",
      needsYou: null,
      failed: false,
    });
  });

  it("reads Failed for an unread failure this app had on the bot's chat, until it is read", () => {
    const { stateOf } = renderTask([bot(CHAT_ID, HOST_A)]);
    act(() => {
      const local = useAppLocalNotificationsStore.getState();
      local.activateIdentity("viewer");
      local.upsert({
        id: "stream-failed",
        originHostId: HOST_A,
        updatedAt: 10,
        readAt: null,
        kind: "stream.transport.error",
        sourceRef: null,
        payload: { kind: "chat", epicId: EPIC_ID, chatId: CHAT_ID },
        message: "The connection to the chat dropped",
        detail: null,
      });
    });
    expect(stateOf(CHAT_ID)).toMatchObject({
      activity: "idle",
      needsYou: null,
      failed: true,
    });

    act(() => {
      useAppLocalNotificationsStore.getState().markAsRead("stream-failed", 20);
    });
    expect(stateOf(CHAT_ID)).toMatchObject({
      activity: "idle",
      needsYou: null,
      failed: false,
    });
  });
});

describe("a task's count of failed conversations", () => {
  afterEach(() => {
    act(() => {
      indicators.setState({ epics: {}, chats: {} }, true);
    });
  });

  function TaskScope(props: { readonly children: ReactNode }): ReactNode {
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    return (
      <NotificationIndicatorsContext.Provider value={indicators}>
        <EpicSessionContext.Provider value={handle}>
          {props.children}
        </EpicSessionContext.Provider>
      </NotificationIndicatorsContext.Provider>
    );
  }

  function failureOf(chatId: string, readAt: number | null): CloudIndicatorRow {
    return turnEnded({
      chatId,
      originHostId: HOST_A,
      at: 10,
      outcome: "errored",
      readAt,
    });
  }

  function conversationsFailed(bots: ReadonlyArray<TaskBotSummary>): number {
    return bots.reduce(
      (count, entry) =>
        count +
        (entry.state.failed ? 1 : 0) +
        entry.threads.filter((thread) => thread.failed).length,
      0,
    );
  }

  it("counts a failure as it comes and stops once it is read", () => {
    warmEpic(EPIC_ID, [bot(CHAT_ID, HOST_A)]);
    const { result } = renderHook(() => useOpenTaskFailedCount(EPIC_ID), {
      wrapper: TaskScope,
    });
    expect(result.current).toBe(0);

    answer([failureOf(CHAT_ID, null)]);
    expect(result.current).toBe(1);

    answer([failureOf(CHAT_ID, 15)]);
    expect(result.current).toBe(0);
  });

  it("does not render a count again for an agent starting, stopping or asking", () => {
    warmEpic(EPIC_ID, [bot(CHAT_ID, HOST_A), bot(OTHER_BOT_ID, HOST_A)]);
    answer([failureOf(CHAT_ID, null)]);
    let renders = 0;
    const { result } = renderHook(
      () => {
        renders += 1;
        return useOpenTaskFailedCount(EPIC_ID);
      },
      { wrapper: TaskScope },
    );
    expect(result.current).toBe(1);
    const mounted = renders;
    const running = (working: string[]): void => {
      act(() => {
        __setHostAgentActivityStateForTests(
          HOST_A,
          { [EPIC_ID]: { working, turn: working } },
          "local",
          null,
        );
      });
    };

    running([OTHER_BOT_ID]);
    running([]);
    seedFeed([approvalEntry("approval-1")]);

    expect(renders).toBe(mounted);
    expect(result.current).toBe(1);
  });

  it.each([
    { name: "a failed bot", member: null, failed: CHAT_ID, expected: 1 },
    {
      name: "a failed direct worker",
      member: chatProjection(WORKER_ID, {
        parentId: CHAT_ID,
        hostId: HOST_A,
      }),
      failed: WORKER_ID,
      expected: 1,
    },
    {
      name: "a failed written thread",
      member: chatProjection(THREAD_ID, {
        chatKind: "thread",
        threadOf: CHAT_ID,
        hostId: HOST_A,
        firstMessageAt: 5,
      }),
      failed: THREAD_ID,
      expected: 1,
    },
    {
      name: "a failed thread nobody has written in",
      member: chatProjection(THREAD_ID, {
        chatKind: "thread",
        threadOf: CHAT_ID,
        hostId: HOST_A,
        firstMessageAt: null,
      }),
      failed: THREAD_ID,
      expected: 0,
    },
  ])(
    "reads $name as the panel's summaries do",
    ({ member, failed, expected }) => {
      warmEpic(EPIC_ID, [
        bot(CHAT_ID, HOST_A),
        ...(member === null ? [] : [member]),
      ]);
      answer([failureOf(failed, null)]);

      const { result } = renderHook(
        () => ({
          summaries: useOpenTaskBotSummaries(EPIC_ID),
          count: useOpenTaskFailedCount(EPIC_ID),
        }),
        { wrapper: TaskScope },
      );

      expect(result.current.count).toBe(expected);
      expect(conversationsFailed(result.current.summaries)).toBe(expected);
    },
  );

  it("leaves the panel's summaries their identity beside a mounted count", () => {
    const renamed = bot(CHAT_ID, HOST_A);
    warmEpic(EPIC_ID, [renamed, bot(OTHER_BOT_ID, HOST_A)]);
    answer([failureOf(CHAT_ID, null)]);
    act(() => {
      __setHostAgentActivityStateForTests(
        HOST_A,
        { [EPIC_ID]: { working: [OTHER_BOT_ID], turn: [OTHER_BOT_ID] } },
        "local",
        null,
      );
    });
    const panel = renderHook(
      () => ({
        summaries: useOpenTaskBotSummaries(EPIC_ID),
        count: useOpenTaskFailedCount(EPIC_ID),
      }),
      { wrapper: TaskScope },
    );
    const working = (): TaskBotSummary | undefined =>
      panel.result.current.summaries.find(
        (entry) => entry.chat.id === OTHER_BOT_ID,
      );
    const before = working();
    expect(before?.state.activity).toBe("working");

    act(() => {
      __getOpenEpicRegistryForTests()
        .peek(EPIC_ID)
        ?.store.setState(({ chats }) => ({
          chats: {
            ...chats,
            byId: { ...chats.byId, [CHAT_ID]: { ...renamed, title: "Other" } },
          },
        }));
    });

    expect(working()).toBe(before);
    const late = renderHook(() => useOpenTaskBotSummaries(EPIC_ID), {
      wrapper: TaskScope,
    });
    expect(late.result.current).toBe(panel.result.current.summaries);
    expect(panel.result.current.count).toBe(1);
  });
});

const BOT: EpicCanvasTileRef = {
  id: "bot-1",
  instanceId: "inst-bot-1",
  type: "chat",
  name: "Bot",
  hostId: "host-1",
};
const THREAD: EpicCanvasTileRef = {
  id: "thread-1",
  instanceId: "inst-thread-1",
  type: "chat",
  name: "Thread",
  hostId: "host-1",
};

/** A task tab with the bot's pane on the left and the thread's on the right. */
function openTaskCanvas(): string {
  const store = useEpicCanvasStore.getState();
  const tabId = store.openEpicTab("task-1", "Task");
  act(() => {
    store.openBotsPaneTileInTab(tabId, BOT);
    store.openSidePaneTileInTab(tabId, THREAD);
  });
  return tabId;
}

function canvasOf(tabId: string) {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error(`Expected a canvas for ${tabId}`);
  return canvas;
}

function paneIdOfRole(tabId: string, role: "bots" | "threads"): string {
  const pane = findPaneByRole(canvasOf(tabId).root, role);
  if (pane === null) throw new Error(`Expected a ${role} pane`);
  return pane.id;
}

function renderInFront(tabId: string, nodeIds: ReadonlyArray<string>) {
  function ViewTab(props: { readonly children: ReactNode }): ReactNode {
    return (
      <EpicViewTabContext.Provider value={tabId}>
        {props.children}
      </EpicViewTabContext.Provider>
    );
  }
  return renderHook(() => useInFrontOnCanvas(nodeIds), { wrapper: ViewTab });
}

describe("what a task's panel marks as in front", () => {
  beforeEach(() => {
    window.localStorage.clear();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    viewport.isMobile = false;
    viewport.tilesThatFit = 1;
  });

  it("marks only the thread on a phone showing one tile, the threads pane being active", () => {
    viewport.isMobile = true;
    const tabId = openTaskCanvas();
    expect(canvasOf(tabId).activePaneId).toBe(paneIdOfRole(tabId, "threads"));

    expect(renderInFront(tabId, [THREAD.id]).result.current).toBe(true);
    expect(renderInFront(tabId, [BOT.id]).result.current).toBe(false);
    expect(
      renderHook(() => useFrontBotChatId(tabId)).result.current,
    ).toBeNull();
  });

  it("marks only the bot on a phone showing one tile, the bots pane being active", () => {
    viewport.isMobile = true;
    const tabId = openTaskCanvas();
    act(() => {
      useEpicCanvasStore
        .getState()
        .setActiveTilePane(tabId, paneIdOfRole(tabId, "bots"));
    });

    expect(renderInFront(tabId, [BOT.id]).result.current).toBe(true);
    expect(renderHook(() => useFrontBotChatId(tabId)).result.current).toBe(
      BOT.id,
    );
    expect(renderInFront(tabId, [THREAD.id]).result.current).toBe(false);
  });

  it("marks both on a phone with room for two tiles when the second slot names the bot", () => {
    viewport.isMobile = true;
    viewport.tilesThatFit = 2;
    const tabId = openTaskCanvas();
    act(() => {
      useEpicCanvasStore.getState().setMobileSecondaryTile(tabId, {
        instanceId: BOT.instanceId,
        transient: false,
      });
    });

    expect(renderInFront(tabId, [BOT.id]).result.current).toBe(true);
    expect(renderInFront(tabId, [THREAD.id]).result.current).toBe(true);
    expect(renderHook(() => useFrontBotChatId(tabId)).result.current).toBe(
      BOT.id,
    );
  });

  it("marks both on the desktop layout, one tab in front of each pane", () => {
    const tabId = openTaskCanvas();

    expect(renderInFront(tabId, [BOT.id]).result.current).toBe(true);
    expect(renderInFront(tabId, [THREAD.id]).result.current).toBe(true);
    expect(renderHook(() => useFrontBotChatId(tabId)).result.current).toBe(
      BOT.id,
    );
  });
});

describe("what goes with a bot when it is archived", () => {
  function row(
    id: string,
    facts: Pick<TaskChatRow, "parentId" | "threadOf" | "chatKind">,
    archivedAt: number | null,
  ): TaskChatRow {
    return {
      id,
      title: id,
      ...facts,
      parentKind: facts.parentId === null ? "none" : "chat",
      appearance: undefined,
      createdAt: 1,
      updatedAt: 1,
      archivedAt,
      ownedByViewer: true,
      hostId: "host-1",
      userId: null,
      starterUserId: null,
      pendingMove: false,
    };
  }
  const chats: ReadonlyArray<TaskChatRow> = [
    row("bot", { parentId: null, threadOf: null, chatKind: "bot" }, null),
    row(
      "thread",
      { parentId: null, threadOf: "bot", chatKind: "thread" },
      null,
    ),
    row("of-bot", { parentId: "bot", threadOf: null, chatKind: "agent" }, null),
    row(
      "of-thread",
      { parentId: "thread", threadOf: null, chatKind: "agent" },
      null,
    ),
    row(
      "nested",
      { parentId: "of-thread", threadOf: null, chatKind: "agent" },
      null,
    ),
    row("put-away", { parentId: "bot", threadOf: null, chatKind: "agent" }, 5),
    row("person", { parentId: "bot", threadOf: null, chatKind: "bot" }, null),
    row("other", { parentId: null, threadOf: null, chatKind: "bot" }, null),
    row(
      "of-other",
      { parentId: "other", threadOf: null, chatKind: "agent" },
      null,
    ),
  ];
  const ids = (members: ReadonlyArray<{ readonly id: string }>) =>
    members.map((member) => member.id);

  it("takes its threads and every agent started under it or a thread, not a person's chat under it nor another bot's agent", () => {
    const group = botGroup({
      botId: "bot",
      chats,
      uncheckedChatIds: [],
      archived: false,
    });
    expect(ids(group.threads)).toEqual(["thread"]);
    expect(ids(group.agents)).toEqual(["of-bot", "of-thread", "nested"]);
  });

  it("brings back only its archived agents on Restore", () => {
    const group = botGroup({
      botId: "bot",
      chats,
      uncheckedChatIds: [],
      archived: true,
    });
    expect(ids(group.agents)).toEqual(["put-away"]);
  });

  it("keeps live and archived thread and agent membership in input order and reports archive presence", () => {
    const mixed: ReadonlyArray<TaskChatRow> = [
      row("bot", { parentId: null, threadOf: null, chatKind: "bot" }, null),
      row(
        "thread-live",
        { parentId: null, threadOf: "bot", chatKind: "thread" },
        null,
      ),
      row(
        "thread-archived",
        { parentId: null, threadOf: "bot", chatKind: "thread" },
        4,
      ),
      row(
        "live-direct",
        { parentId: "bot", threadOf: null, chatKind: "agent" },
        null,
      ),
      row(
        "archived-direct",
        { parentId: "bot", threadOf: null, chatKind: "agent" },
        5,
      ),
      row(
        "live-thread-agent",
        { parentId: "thread-live", threadOf: null, chatKind: "agent" },
        null,
      ),
      row(
        "archived-thread-agent",
        { parentId: "thread-live", threadOf: null, chatKind: "agent" },
        6,
      ),
      row(
        "live-archived-thread-agent",
        { parentId: "thread-archived", threadOf: null, chatKind: "agent" },
        null,
      ),
      row(
        "archived-archived-thread-agent",
        { parentId: "thread-archived", threadOf: null, chatKind: "agent" },
        7,
      ),
      row(
        "archived-bot",
        { parentId: null, threadOf: null, chatKind: "bot" },
        8,
      ),
      row(
        "live-child-of-archived-bot",
        { parentId: "archived-bot", threadOf: null, chatKind: "agent" },
        null,
      ),
      row(
        "archived-grandchild-of-live-agent",
        {
          parentId: "live-child-of-archived-bot",
          threadOf: null,
          chatKind: "agent",
        },
        9,
      ),
      row(
        "archived-child-of-archived-bot",
        { parentId: "archived-bot", threadOf: null, chatKind: "agent" },
        9,
      ),
      row(
        "archived-thread-of-archived-bot",
        { parentId: null, threadOf: "archived-bot", chatKind: "thread" },
        10,
      ),
      row(
        "archived-bot-thread-agent",
        {
          parentId: "archived-thread-of-archived-bot",
          threadOf: null,
          chatKind: "agent",
        },
        11,
      ),
      row(
        "other-bot",
        { parentId: null, threadOf: null, chatKind: "bot" },
        null,
      ),
      row(
        "other-agent",
        { parentId: "other-bot", threadOf: null, chatKind: "agent" },
        12,
      ),
    ];
    const live = botGroup({
      botId: "bot",
      chats: mixed,
      uncheckedChatIds: [],
      archived: false,
    });
    const archived = botGroup({
      botId: "bot",
      chats: mixed,
      uncheckedChatIds: [],
      archived: true,
    });
    const archivedBots = archivedTaskBots({
      chats: mixed,
      uncheckedChatIds: [],
    });

    expect(ids(live.threads)).toEqual(["thread-live"]);
    expect(ids(live.agents)).toEqual([
      "live-direct",
      "live-thread-agent",
      "live-archived-thread-agent",
    ]);
    expect(ids(archived.threads)).toEqual(["thread-archived"]);
    expect(ids(archived.agents)).toEqual([
      "archived-direct",
      "archived-thread-agent",
      "archived-archived-thread-agent",
    ]);
    expect(
      archivedBots.map((bot) => [
        bot.chat.id,
        [...bot.threadIds],
        ids(bot.agents),
      ]),
    ).toEqual([
      [
        "archived-bot",
        ["archived-thread-of-archived-bot"],
        [
          "archived-grandchild-of-live-agent",
          "archived-child-of-archived-bot",
          "archived-bot-thread-agent",
        ],
      ],
    ]);
  });
  // A terminal agent the host is still converting arrives as an ordinary,
  // parentless row; archived, it is no bot to count or restore until the
  // host reports the move done. Its id still makes a chat under it an agent.
  it("lists an archived terminal agent being converted only once its move is done", () => {
    const moving = {
      ...row("moving", { parentId: null, threadOf: null, chatKind: null }, 7),
      pendingMove: true,
    };
    const underMoving = row(
      "under-moving",
      { parentId: "moving", threadOf: null, chatKind: null },
      8,
    );

    expect(
      ids(
        archivedTaskBots({
          chats: [moving, underMoving],
          uncheckedChatIds: [],
        }).map((bot) => bot.chat),
      ),
    ).toEqual([]);
    expect(
      ids(
        archivedTaskBots({
          chats: [{ ...moving, pendingMove: false }, underMoving],
          uncheckedChatIds: [],
        }).map((bot) => bot.chat),
      ),
    ).toEqual(["moving"]);
  });
});

describe("the threads the panel lists under a bot", () => {
  function threadOf(id: string, firstMessageAt: number | null | undefined) {
    return chatProjection(id, {
      title: id,
      chatKind: "thread",
      threadOf: CHAT_ID,
      hostId: HOST_A,
      updatedAt: 1,
      ...(firstMessageAt === undefined ? {} : { firstMessageAt }),
    });
  }

  it("leaves out a thread nobody has written in, keeps one written in, one whose host says nothing and one started from a message, and keeps a bot nobody has written in", () => {
    const task = renderTask([
      { ...bot(CHAT_ID, HOST_A), firstMessageAt: null },
      threadOf("never", null),
      threadOf("written", 5),
      threadOf("older-host", undefined),
      { ...threadOf("anchored", null), anchorMessageId: "message-1" },
    ]);

    const [listed] = task.bots();

    expect(listed.chat.id).toBe(CHAT_ID);
    expect(listed.threads.map((entry) => entry.chat.id).sort()).toEqual([
      "anchored",
      "older-host",
      "written",
    ]);
  });
});
