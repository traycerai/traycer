/**
 * `useStripSections` reads the REAL cloud notification feed (prompts and
 * unread outcomes), the real activity store and the strip's indicator context
 * the way `strip-task-agents.test.tsx` does, and hands back the entries the
 * Activity view draws. The strip's items are plain data: the hook reads five
 * controller fields and nothing else.
 */
import { ArchivedNotificationChatsContext } from "@/stores/notifications/archived-notification-chats";
import { createElement, useContext, useMemo, type ReactNode } from "react";
import {
  act,
  cleanup,
  renderHook,
  type RenderHookResult,
} from "@testing-library/react";
import { outdatedTimeout } from "y-protocols/awareness";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/hooks/notifications/use-fleet-notification-indicators", () => ({
  useFleetNotificationIndicators: vi.fn(),
}));
import type { HostNotificationsIndicatorState } from "@traycer/protocol/host/notifications/contracts";
import { NotificationIndicatorsProvider } from "@/components/notifications/notification-indicators-provider";
import { useFleetNotificationIndicators } from "@/hooks/notifications/use-fleet-notification-indicators";
import { NotificationFeedModeContext } from "@/lib/notifications/notification-feed-mode-context";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { ArchivedNotificationChatsProvider } from "@/providers/archived-notification-chats-provider";
import {
  __getChatSessionRegistryForTests,
  disposeAllChatSessions,
} from "@/lib/registries/chat-session-registry";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityStateForTests,
} from "@/stores/agent-activity-store";
import {
  createChatSessionStore,
  type ChatSessionState,
} from "@/stores/chats/chat-session-store";
import type { HighlightUnread } from "@/lib/layout/layout-arrangement";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { selectCloudNotificationIndicatorProjection } from "@/stores/notifications/notification-indicator-state";
import { useLayoutStore } from "@/stores/layout/layout-store";
import {
  groupNeedsYouByEpic,
  useNeedsYouItems,
} from "@/stores/notifications/needs-you-items";
import { tabItemId, type SplitStripItem } from "@/stores/tabs/layout";
import type { HeaderTab } from "@/stores/tabs/types";
import { StripNeedsYouContext } from "../strip-needs-you-context";
import type { StripSectionEntry, StripSectionGroup } from "../strip-sections";
import { useStripSections } from "../use-strip-sections";
import {
  cloudRow,
  draftTab,
  epicTab,
  refOf,
  tabItem,
} from "./strip-sections-fixture";
import { chatProjection, coolAllEpics, warmEpic } from "./warm-epic-fixture";

let coldArchivedChatIds: ReadonlySet<string> = new Set();

vi.mocked(useFleetNotificationIndicators).mockImplementation(({ scopes }) =>
  scopes.map((scope) => ({
    hostId: scope.hostId,
    chatIds: scope.chatIds,
    dead: false,
    reachable: true,
    asked: true,
    data: {
      epics: {},
      chats: {},
      complete: true,
      archivedChatIds: scope.chatIds.filter((chatId) =>
        coldArchivedChatIds.has(chatId),
      ),
    },
    hasAnswer: true,
    isPending: false,
    error: null,
  })),
);

const NO_FLAGS: HostNotificationsIndicatorState = {
  pendingApproval: false,
  pendingInterview: false,
  pendingFork: false,
  unreadFailure: false,
  unreadDone: false,
  unreadCount: 0,
  unreadWorthReading: false,
};

function splitItem(left: HeaderTab, right: HeaderTab): SplitStripItem {
  return {
    kind: "split",
    id: "split-1",
    left: { kind: "tab", ref: refOf(left) },
    right: { kind: "tab", ref: refOf(right) },
    focusedSide: "left",
    routeBackingSide: "left",
    leftRatio: 0.5,
  };
}

/**
 * The strip's one needs-you read, as `StripNeedsYouScope` splits it (which the
 * strip-boundary suite drives for real): the prompts by task, and `rowless`,
 * the prompts of tasks outside `withRow`, which the hook files as Needs you
 * entries of their own.
 */
function NeedsYouReads(props: {
  readonly withRow: ReadonlySet<string>;
  readonly children: ReactNode;
}): ReactNode {
  const items = useNeedsYouItems("all");
  const byEpic = groupNeedsYouByEpic(items);
  const nested = [...props.withRow].flatMap(
    (epicId) => byEpic.get(epicId) ?? [],
  );
  return (
    <StripNeedsYouContext.Provider
      value={{
        byEpic,
        rowless: items.filter((item) => !nested.includes(item)),
      }}
    >
      {props.children}
    </StripNeedsYouContext.Provider>
  );
}

function wrapperOf(
  epics: Readonly<Record<string, HostNotificationsIndicatorState>>,
  withRow: ReadonlySet<string>,
) {
  return function Wrapper(props: { readonly children: ReactNode }): ReactNode {
    return createElement(
      NotificationFeedModeContext.Provider,
      { value: "cloud" },
      <NotificationIndicatorsProvider indicators={{ epics, chats: {} }}>
        <NeedsYouReads withRow={withRow}>{props.children}</NeedsYouReads>
      </NotificationIndicatorsProvider>,
    );
  };
}

function archiveAwareWrapperOf(
  epicIds: readonly string[],
  chatIds: readonly string[],
) {
  const withRow = new Set(epicIds);
  function CloudIndicators({ children }: { children: ReactNode }) {
    const rows = useCloudNotificationsStore((state) => state.rows);
    const archived = useContext(ArchivedNotificationChatsContext);
    const indicators = useMemo(
      () =>
        selectCloudNotificationIndicatorProjection(
          rows,
          { epicIds, archived },
          chatIds,
        ).aggregate,
      [rows, archived],
    );
    return (
      <NotificationIndicatorsProvider indicators={indicators}>
        <NeedsYouReads withRow={withRow}>{children}</NeedsYouReads>
      </NotificationIndicatorsProvider>
    );
  }
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <NotificationFeedModeContext.Provider value="cloud">
        <ArchivedNotificationChatsProvider>
          <CloudIndicators>{children}</CloudIndicators>
        </ArchivedNotificationChatsProvider>
      </NotificationFeedModeContext.Provider>
    );
  };
}

/** The entry's key: a strip item's id, or the feed row of a task without one. */
function keyOf(entry: StripSectionEntry): string {
  return entry.kind === "tabs"
    ? entry.itemId
    : `prompt:${entry.item.row.feedId}`;
}

const COMMAND_APPROVAL: ChatSessionState["pendingApprovals"][number] = {
  kind: "tool",
  approvalId: "approval-1",
  toolName: "bash",
  description: "Run a command",
  input: null,
  planId: null,
  actions: [],
  requestedAt: 1,
  reason: null,
  reviewing: null,
};

/** A warm chat session of `epicId`, waiting on an approval or, with `null`, on nothing. */
function setChatApproval(
  epicId: string,
  chatId: string,
  approval: ChatSessionState["pendingApprovals"][number] | null,
): void {
  const registry = __getChatSessionRegistryForTests();
  const key = { epicId, chatId, hostId: "host-a", scopeKey: "strip-sections" };
  const handle = registry.acquire(key, () =>
    createChatSessionStore({
      environment: CHAT_STORE_TEST_ENVIRONMENT,
      hostId: "host-a",
      epicId,
      chatId,
      userId: null,
      onAuthError: null,
      onProviderAuthError: null,
      wakeTransport: null,
      streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
      streamClientFactory: () => ({
        sendAction: () => undefined,
        sameTurnSteeringProtocolSupported: () => true,
        draftBlobBridgeSupported: () => true,
        requestTranscriptRange: () => undefined,
        requestResnapshot: () => undefined,
        heldRecordsLine: () => null,
        close: () => undefined,
      }),
    }),
  );
  handle.store.setState({
    pendingApprovals: approval === null ? [] : [approval],
  });
}

beforeEach(() => {
  coldArchivedChatIds = new Set();
  useCloudNotificationsStore.getState().reset();
});

afterEach(() => {
  cleanup();
  disposeAllChatSessions();
  coolAllEpics();
  __resetAgentActivityStoreForTests();
  useCloudNotificationsStore.getState().reset();
  coldArchivedChatIds = new Set();
  vi.mocked(useFleetNotificationIndicators).mockClear();
  useLayoutStore.setState(useLayoutStore.getInitialState(), true);
});

describe("useStripSections", () => {
  it("sorts the strip into its four sections, keeps tab order within each and files a task without a row at the end of Needs you", () => {
    const idle = epicTab("epic-idle");
    const working = epicTab("epic-working");
    const needsApproval = epicTab("epic-approval");
    const background = epicTab("epic-background");
    const done = epicTab("epic-done");
    const needsReply = epicTab("epic-reply");
    const splitIdle = epicTab("epic-split-idle");
    const splitFailed = epicTab("epic-split-failed");
    const tabs = [
      idle,
      working,
      needsApproval,
      background,
      done,
      needsReply,
      splitIdle,
      splitFailed,
    ];
    const layoutItems = [
      tabItem(idle),
      tabItem(working),
      tabItem(needsApproval),
      tabItem(background),
      tabItem(done),
      tabItem(needsReply),
      splitItem(splitIdle, splitFailed),
    ];
    __setAgentActivityStateForTests(
      {
        "epic-working": { working: ["agent-1"], turn: ["agent-1"] },
        "epic-background": { working: ["agent-2"], turn: [] },
      },
      "local",
      "connected",
    );
    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [
          // The newer request is the later tab: order follows the strip, not the clock.
          cloudRow({
            entryId: "approval",
            at: 2_000,
            epicId: "epic-approval",
            entry: { kind: "approval.requested", agentTitle: "Deploy agent" },
          }),
          cloudRow({
            entryId: "reply",
            at: 3_000,
            epicId: "epic-reply",
            entry: { kind: "interview.requested", agentTitle: "Design agent" },
          }),
          cloudRow({
            entryId: "orphan",
            at: 100,
            epicId: "epic-orphan",
            entry: { kind: "approval.requested", agentTitle: "Orphan agent" },
          }),
          cloudRow({
            entryId: "done",
            at: 5_000,
            epicId: "epic-done",
            entry: { kind: "agent.stopped", failed: false },
          }),
          cloudRow({
            entryId: "failed",
            at: 6_000,
            epicId: "epic-split-failed",
            entry: { kind: "agent.stopped", failed: true },
          }),
        ],
        summary: { totalCount: 5, unreadCount: 5, attentionCount: 3 },
        version: 1,
      });
    });

    const { result } = renderHook(
      () =>
        useStripSections({
          headerItemIds: layoutItems.map((item) => item.id),
          layoutItems,
          tabs,
        }),
      {
        wrapper: wrapperOf(
          {
            "epic-approval": { ...NO_FLAGS, pendingApproval: true },
            "epic-reply": { ...NO_FLAGS, pendingInterview: true },
            "epic-done": { ...NO_FLAGS, unreadDone: true },
            "epic-split-failed": { ...NO_FLAGS, unreadFailure: true },
          },
          new Set(
            tabs.flatMap((tab) => (tab.kind === "epic" ? [tab.epicId] : [])),
          ),
        ),
      },
    );

    expect(
      result.current.map(({ section, entries }) => ({
        section,
        keys: entries.map(keyOf),
      })),
    ).toEqual([
      {
        section: "needs-you",
        keys: [
          tabItemId(refOf(needsApproval)),
          tabItemId(refOf(needsReply)),
          "prompt:cloud:orphan",
        ],
      },
      {
        section: "to-review",
        keys: [tabItemId(refOf(done)), "split-1"],
      },
      {
        section: "working",
        keys: [tabItemId(refOf(working)), tabItemId(refOf(background))],
      },
      { section: "idle", keys: [tabItemId(refOf(idle))] },
    ]);

    const entryOf = (key: string): StripSectionEntry => {
      const found = result.current
        .flatMap(({ entries }) => entries)
        .find((entry) => keyOf(entry) === key);
      if (found === undefined) throw new Error(`no entry ${key}`);
      return found;
    };
    const rowsOf = (key: string) => {
      const entry = entryOf(key);
      return entry.kind === "tabs"
        ? entry.members.map((member) => member.row)
        : [entry.row];
    };
    expect(rowsOf(tabItemId(refOf(needsApproval)))).toEqual([
      {
        section: "needs-you",
        reason: "approval",
        agentTitle: "Deploy agent",
        // Its task is not open here, so the chat's kind is not known.
        agentTitleKind: "chat",
        count: 1,
        createdAt: 2_000,
      },
    ]);
    expect(rowsOf("prompt:cloud:orphan")).toEqual([
      {
        section: "needs-you",
        reason: "approval",
        agentTitle: "Orphan agent",
        agentTitleKind: "chat",
        count: 1,
        createdAt: 100,
      },
    ]);
    expect(rowsOf(tabItemId(refOf(done)))).toEqual([
      { section: "to-review", outcome: "done", at: 5_000 },
    ]);
    // A split pair is one entry, in the section of its more urgent half.
    const pair = entryOf("split-1");
    expect(pair.section).toBe("to-review");
    expect(rowsOf("split-1").map((row) => row.section)).toEqual([
      "idle",
      "to-review",
    ]);
    expect(rowsOf(tabItemId(refOf(working)))).toEqual([
      {
        section: "working",
        agents: { turn: 1, background: 0, coverage: "indeterminate" },
      },
    ]);
  });

  it("puts a task whose warm session is waiting on an approval in Needs you, with no prompt notification behind it", () => {
    const tab = epicTab("epic-gated");
    const layoutItems = [tabItem(tab)];
    warmEpic("epic-gated", [chatProjection("chat-gated", {})]);
    act(() => {
      setChatApproval("epic-gated", "chat-gated", COMMAND_APPROVAL);
    });

    const { result } = renderHook(
      () =>
        useStripSections({
          headerItemIds: layoutItems.map((item) => item.id),
          layoutItems,
          tabs: [tab],
        }),
      { wrapper: wrapperOf({}, new Set(["epic-gated"])) },
    );

    expect(
      result.current.map(({ section, entries }) => ({
        section,
        keys: entries.map(keyOf),
      })),
    ).toEqual([{ section: "needs-you", keys: [tabItemId(refOf(tab))] }]);
    const [needsYou] = result.current;
    expect(needsYou.entries[0]).toMatchObject({
      members: [
        {
          row: {
            section: "needs-you",
            reason: "approval",
            agentTitle: null,
            count: 0,
            createdAt: null,
          },
        },
      ],
    });

    // The gate resolves: the task leaves Needs you without any notification change.
    act(() => {
      setChatApproval("epic-gated", "chat-gated", null);
    });
    expect(result.current.map(({ section }) => section)).toEqual(["idle"]);
  });

  it("keeps its waiting-reason subscriptions through a tab list rebuilt by a draft's change", () => {
    const tab = epicTab("epic-gated");
    const layoutItems = [tabItem(tab)];
    warmEpic("epic-gated", [chatProjection("chat-gated", {})]);
    act(() => {
      setChatApproval("epic-gated", "chat-gated", null);
    });
    const chat = __getChatSessionRegistryForTests()
      .listHandles()
      .find((handle) => handle.epicId === "epic-gated");
    if (chat === undefined) throw new Error("the chat session is not warm");
    const subscribe = vi.spyOn(chat.store, "subscribe");

    const view = renderHook(
      (props: { readonly draftName: string }) =>
        useStripSections({
          headerItemIds: layoutItems.map((item) => item.id),
          layoutItems,
          tabs: [tab, draftTab(props.draftName)],
        }),
      {
        initialProps: { draftName: "Untitled" },
        wrapper: wrapperOf({}, new Set(["epic-gated"])),
      },
    );
    const subscribed = subscribe.mock.calls.length;
    view.rerender({ draftName: "Fix the build" });

    expect(subscribed).toBeGreaterThan(0);
    expect(subscribe.mock.calls.length).toBe(subscribed);
  });

  it("leaves a task with only a skippable message out of To review while Important only is chosen", () => {
    const skippable = epicTab("epic-skippable");
    const mustRead = epicTab("epic-must-read");
    const failed = epicTab("epic-failed");
    const asking = epicTab("epic-asking");
    const tabs = [skippable, mustRead, failed, asking];
    const layoutItems = tabs.map(tabItem);
    const unread = { ...NO_FLAGS, unreadDone: true };
    // One object for every render, as the strip passes it: only the setting
    // changes below.
    const controller = {
      headerItemIds: layoutItems.map((item) => item.id),
      layoutItems,
      tabs,
    };
    const { result } = renderHook(() => useStripSections(controller), {
      wrapper: wrapperOf(
        {
          "epic-skippable": unread,
          "epic-must-read": { ...unread, unreadWorthReading: true },
          "epic-failed": { ...unread, unreadFailure: true },
          "epic-asking": { ...unread, pendingInterview: true },
        },
        new Set(
          tabs.flatMap((tab) => (tab.kind === "epic" ? [tab.epicId] : [])),
        ),
      ),
    });
    const highlight = (highlightUnread: HighlightUnread) => {
      act(() => {
        const { arrangement, setArrangement } = useLayoutStore.getState();
        setArrangement({ ...arrangement, highlightUnread });
      });
    };
    const sections = () =>
      result.current.map(({ section, entries }) => ({
        section,
        keys: entries.map(keyOf),
      }));
    const key = (tab: HeaderTab) => tabItemId(refOf(tab));
    const everyUpdate = [
      { section: "needs-you", keys: [key(asking)] },
      {
        section: "to-review",
        keys: [key(skippable), key(mustRead), key(failed)],
      },
    ];

    expect(sections()).toEqual(everyUpdate);
    highlight("worth-reading");
    expect(sections()).toEqual([
      { section: "needs-you", keys: [key(asking)] },
      { section: "to-review", keys: [key(mustRead), key(failed)] },
      { section: "idle", keys: [key(skippable)] },
    ]);
    highlight("all");
    expect(sections()).toEqual(everyUpdate);
  });

  it("times a To review task by its latest message that counts under the chosen setting", () => {
    const marked = epicTab("epic-marked");
    const unmarked = epicTab("epic-unmarked");
    const tabs = [marked, unmarked];
    const layoutItems = tabs.map(tabItem);
    const completion = (entryId: string, at: number, epicId: string) =>
      cloudRow({
        entryId,
        at,
        epicId,
        entry: { kind: "agent.stopped", failed: false },
      });
    const reply = (
      entryId: string,
      at: number,
      epicId: string,
      reading: "must_read" | "skippable",
    ) => {
      const row = completion(entryId, at, epicId);
      return {
        ...row,
        entry: {
          ...row.entry,
          payload: {
            kind: "chat" as const,
            epicId,
            chatId: `chat-${entryId}`,
            agentName: "Agent",
            taskTitle: epicId,
            outcome: "completed" as const,
            personReply: { preview: "Done", count: 1, reading },
          },
        },
      };
    };
    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [
          reply("important", 1_000, "epic-marked", "must_read"),
          reply("aside", 2_000, "epic-marked", "skippable"),
          completion("plain", 3_000, "epic-unmarked"),
          reply("later-aside", 4_000, "epic-unmarked", "skippable"),
        ],
        summary: { totalCount: 4, unreadCount: 4, attentionCount: 0 },
        version: 1,
      });
    });
    const unread = { ...NO_FLAGS, unreadDone: true, unreadWorthReading: true };
    const controller = {
      headerItemIds: layoutItems.map((item) => item.id),
      layoutItems,
      tabs,
    };
    const { result } = renderHook(() => useStripSections(controller), {
      wrapper: wrapperOf(
        { "epic-marked": unread, "epic-unmarked": unread },
        new Set(
          tabs.flatMap((tab) => (tab.kind === "epic" ? [tab.epicId] : [])),
        ),
      ),
    });
    const highlight = (highlightUnread: HighlightUnread) => {
      act(() => {
        const { arrangement, setArrangement } = useLayoutStore.getState();
        setArrangement({ ...arrangement, highlightUnread });
      });
    };
    const reviewTimes = () =>
      result.current
        .flatMap(({ entries }) => entries)
        .flatMap((entry) =>
          entry.kind === "tabs" ? entry.members.map(({ row }) => row) : [],
        )
        .map((row) => (row.section === "to-review" ? row.at : null));

    expect(reviewTimes()).toEqual([2_000, 4_000]);
    highlight("worth-reading");
    expect(reviewTimes()).toEqual([1_000, 3_000]);
    highlight("all");
    expect(reviewTimes()).toEqual([2_000, 4_000]);
  });

  it("filters archived chat outcomes from task rows but keeps chat flags and prompts", () => {
    const approval = epicTab("approval-task");
    const done = epicTab("done-task");
    const failed = epicTab("failed-task");
    const doneSiblings = epicTab("done-siblings");
    const failedSiblings = epicTab("failed-siblings");
    const cold = epicTab("cold-task");
    const tabs = [approval, done, failed, doneSiblings, failedSiblings, cold];
    const layoutItems = tabs.map(tabItem);
    warmEpic("approval-task", [
      chatProjection("chat-approval", { chatKind: "agent" }),
    ]);
    warmEpic("done-task", [
      chatProjection("done-parent", { chatKind: "bot" }),
      chatProjection("chat-done-child", {
        chatKind: "agent",
        parentId: "done-parent",
      }),
    ]);
    warmEpic("failed-task", [
      chatProjection("chat-failed", { chatKind: "agent" }),
    ]);
    warmEpic("done-siblings", [
      chatProjection("chat-done-old", { chatKind: "agent" }),
      chatProjection("chat-done-live", { chatKind: "agent" }),
    ]);
    warmEpic("failed-siblings", [
      chatProjection("chat-failed-old", { chatKind: "agent" }),
      chatProjection("chat-failed-live", { chatKind: "agent" }),
    ]);
    coldArchivedChatIds = new Set(["chat-cold"]);
    const terminal = (
      epicId: string,
      at: number,
      chatId: string,
      failed: boolean,
    ) =>
      cloudRow({
        entryId: chatId,
        epicId,
        at,
        chatId,
        entry: { kind: "agent.stopped", failed },
      });
    const rows = [
      terminal("approval-task", 900, "chat-approval", false),
      cloudRow({
        entryId: "approval-request",
        epicId: "approval-task",
        at: 901,
        chatId: "chat-approval",
        entry: { kind: "approval.requested", agentTitle: "Approval" },
      }),
      cloudRow({
        entryId: "interview-request",
        epicId: "approval-task",
        at: 902,
        chatId: "chat-approval",
        entry: { kind: "interview.requested", agentTitle: "Question" },
      }),
      terminal("done-task", 1_000, "chat-done-child", false),
      terminal("failed-task", 1_100, "chat-failed", true),
      terminal("done-siblings", 2_000, "chat-done-old", false),
      terminal("done-siblings", 1_300, "chat-done-live", false),
      terminal("failed-siblings", 2_500, "chat-failed-old", true),
      terminal("failed-siblings", 1_500, "chat-failed-live", true),
      terminal("cold-task", 1_600, "chat-cold", false),
    ];
    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows,
        summary: {
          totalCount: rows.length,
          unreadCount: rows.length,
          attentionCount: 2,
        },
        version: 1,
      });
    });
    const { result } = renderHook(
      () =>
        useStripSections({
          headerItemIds: layoutItems.map((item) => item.id),
          layoutItems,
          tabs,
        }),
      {
        wrapper: archiveAwareWrapperOf(
          tabs.map((tab) => (tab.kind === "epic" ? tab.epicId : tab.id)),
          rows.flatMap((row) => (row.entry.chatId ? [row.entry.chatId] : [])),
        ),
      },
    );
    const key = (tab: HeaderTab) => tabItemId(refOf(tab));
    const review = () =>
      result.current
        .flatMap(({ entries }) => entries)
        .flatMap((entry) =>
          entry.kind === "tabs"
            ? entry.members.flatMap(({ row }) =>
                row.section === "to-review"
                  ? [{ id: entry.itemId, outcome: row.outcome, at: row.at }]
                  : [],
              )
            : [],
        );
    const archive = (
      epicId: string,
      chatId: string,
      archivedAt: number | null,
    ) => {
      const handle = __getOpenEpicRegistryForTests().peek(epicId);
      if (handle === null) throw new Error(epicId + " is not open");
      act(() =>
        handle.store.setState((state) => ({
          chats: {
            ...state.chats,
            byId: {
              ...state.chats.byId,
              [chatId]: { ...state.chats.byId[chatId], archivedAt },
            },
          },
        })),
      );
    };
    expect(review()).toEqual([
      { id: key(done), outcome: "done", at: 1_000 },
      { id: key(failed), outcome: "failed", at: 1_100 },
      { id: key(doneSiblings), outcome: "done", at: 2_000 },
      { id: key(failedSiblings), outcome: "failed", at: 2_500 },
    ]);
    archive("approval-task", "chat-approval", 3_000);
    archive("done-task", "done-parent", 3_001);
    archive("failed-task", "chat-failed", 3_002);
    archive("done-siblings", "chat-done-old", 3_003);
    archive("failed-siblings", "chat-failed-old", 3_004);
    expect(
      result.current.map(({ section, entries }) => [
        section,
        entries.map(keyOf),
      ]),
    ).toEqual([
      ["needs-you", [key(approval)]],
      ["to-review", [key(doneSiblings), key(failedSiblings)]],
      ["idle", [key(done), key(failed), key(cold)]],
    ]);
    expect(review()).toEqual([
      { id: key(doneSiblings), outcome: "done", at: 1_300 },
      { id: key(failedSiblings), outcome: "failed", at: 1_500 },
    ]);
    archive("done-task", "done-parent", null);
    archive("failed-task", "chat-failed", null);
    archive("done-siblings", "chat-done-old", null);
    archive("failed-siblings", "chat-failed-old", null);
    expect(review()).toEqual([
      { id: key(done), outcome: "done", at: 1_000 },
      { id: key(failed), outcome: "failed", at: 1_100 },
      { id: key(doneSiblings), outcome: "done", at: 2_000 },
      { id: key(failedSiblings), outcome: "failed", at: 2_500 },
    ]);
    const exact = selectCloudNotificationIndicatorProjection(
      useCloudNotificationsStore.getState().rows,
      [],
      ["chat-approval", "chat-done-child", "chat-failed"],
    ).aggregate.chats;
    expect(exact["chat-approval"]).toMatchObject({
      pendingApproval: true,
      pendingInterview: true,
      unreadDone: true,
    });
    expect(exact["chat-failed"]).toMatchObject({ unreadFailure: true });
    expect(
      Object.values(useCloudNotificationsStore.getState().rows).every(
        (row) => row?.entry.readAt === null,
      ),
    ).toBe(true);
  });

  it("keeps a skippable row's time where Important only cannot rule it out", () => {
    const unknown = epicTab("epic-unknown");
    const failed = epicTab("epic-failed");
    const tabs = [unknown, failed];
    const layoutItems = tabs.map(tabItem);
    const skippableRow = (at: number, epicId: string, hasFailed: boolean) => {
      const row = cloudRow({
        entryId: epicId,
        at,
        epicId,
        entry: { kind: "agent.stopped", failed: hasFailed },
      });
      return {
        ...row,
        entry: {
          ...row.entry,
          payload: {
            kind: "chat" as const,
            epicId,
            chatId: `chat-${epicId}`,
            agentName: "Agent",
            taskTitle: epicId,
            outcome: hasFailed ? ("errored" as const) : ("completed" as const),
            personReply: {
              preview: "Done",
              count: 1,
              reading: "skippable" as const,
            },
          },
        },
      };
    };
    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [
          skippableRow(1_000, "epic-unknown", false),
          skippableRow(2_000, "epic-failed", true),
        ],
        summary: { totalCount: 2, unreadCount: 2, attentionCount: 0 },
        version: 1,
      });
    });
    const controller = {
      headerItemIds: layoutItems.map((item) => item.id),
      layoutItems,
      tabs,
    };
    const { result } = renderHook(() => useStripSections(controller), {
      wrapper: wrapperOf(
        {
          "epic-unknown": {
            ...NO_FLAGS,
            unreadDone: true,
            unreadWorthReading: null,
          },
          "epic-failed": { ...NO_FLAGS, unreadFailure: true },
        },
        new Set(
          tabs.flatMap((tab) => (tab.kind === "epic" ? [tab.epicId] : [])),
        ),
      ),
    });
    act(() => {
      const { arrangement, setArrangement } = useLayoutStore.getState();
      setArrangement({ ...arrangement, highlightUnread: "worth-reading" });
    });

    expect(
      result.current
        .flatMap(({ entries }) => entries)
        .flatMap((entry) =>
          entry.kind === "tabs" ? entry.members.map(({ row }) => row) : [],
        )
        .map((row) => (row.section === "to-review" ? row.at : null)),
    ).toEqual([1_000, 2_000]);
  });

  describe("a task worked only on another machine", () => {
    const tab = epicTab("epic-remote");
    const layoutItems = [tabItem(tab)];

    function renderStrip(): RenderHookResult<
      readonly StripSectionGroup[],
      unknown
    > {
      return renderHook(
        () =>
          useStripSections({
            headerItemIds: layoutItems.map((item) => item.id),
            layoutItems,
            tabs: [tab],
          }),
        { wrapper: wrapperOf({}, new Set<string>()) },
      );
    }

    function sectionsOf(
      result: RenderHookResult<readonly StripSectionGroup[], unknown>["result"],
    ): string[] {
      return result.current.map(({ section }) => section);
    }

    function sendFleetFrame(working: readonly string[]): void {
      act(() => {
        __setAgentActivityStateForTests(
          { "epic-remote": { working: [...working], turn: [] } },
          "cloud",
          "connected",
        );
      });
    }

    function sendNarrowFrame(): void {
      act(() => {
        __setAgentActivityStateForTests({}, "local", "disconnected");
      });
    }

    it("stays in Working through a narrow frame and falls to Idle once the carry expires", () => {
      vi.useFakeTimers();
      const { result } = renderStrip();
      sendFleetFrame(["agent-remote"]);
      expect(sectionsOf(result)).toEqual(["working"]);

      sendNarrowFrame();
      expect(sectionsOf(result)).toEqual(["working"]);

      act(() => {
        vi.advanceTimersByTime(outdatedTimeout);
      });
      expect(sectionsOf(result)).toEqual(["idle"]);
    });

    it("falls to Idle at once when the next fleet-spanning frame leaves it out", () => {
      const { result } = renderStrip();
      sendFleetFrame(["agent-remote"]);
      sendNarrowFrame();
      expect(sectionsOf(result)).toEqual(["working"]);

      sendFleetFrame([]);

      expect(sectionsOf(result)).toEqual(["idle"]);
    });
  });
});
