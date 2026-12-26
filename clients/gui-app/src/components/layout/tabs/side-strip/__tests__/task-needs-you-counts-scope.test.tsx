import { useLayoutEffect, type ReactNode } from "react";
import {
  act,
  cleanup,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NotificationFeedModeContext } from "@/lib/notifications/notification-feed-mode-context";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { EMPTY_NOTIFICATION_INDICATOR_STATE } from "@/stores/notifications/notification-indicator-state";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import { EMPTY_RECORD_STAND_INS } from "@/stores/epics/open-epic/types";
import { chatProjection, coolAllEpics, warmEpic } from "./warm-epic-fixture";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useFiledNeedsYouItems } from "@/stores/notifications/needs-you-items";
import { useNeedsYouConversations } from "../task-needs-you-counts";
import { TaskNeedsYouCountsScope } from "../task-needs-you-counts-scope";
import { useTaskNeedsYouReading } from "../task-needs-you-reading";
import { cloudRow } from "./strip-sections-fixture";

function ReadingCommit(props: {
  readonly epicId: string;
  readonly observe: (epicId: string, count: number | null) => void;
}): ReactNode {
  const { epicId, observe } = props;
  const reading = useTaskNeedsYouReading(
    epicId,
    EMPTY_NOTIFICATION_INDICATOR_STATE,
  );
  useLayoutEffect(() => {
    observe(epicId, reading?.count ?? null);
  }, [epicId, observe, reading]);
  return null;
}

function ReadingList(props: {
  readonly epicIds: ReadonlyArray<string>;
  readonly observe: (epicId: string, count: number | null) => void;
}): ReactNode {
  return (
    <NotificationFeedModeContext.Provider value="cloud">
      <TaskNeedsYouCountsScope epicIds={props.epicIds}>
        {props.epicIds.map((epicId) => (
          <ReadingCommit key={epicId} epicId={epicId} observe={props.observe} />
        ))}
      </TaskNeedsYouCountsScope>
    </NotificationFeedModeContext.Provider>
  );
}

describe("TaskNeedsYouCountsScope", () => {
  beforeEach(() => {
    useCloudNotificationsStore.getState().reset();
    coolAllEpics();
  });

  afterEach(() => {
    cleanup();
    coolAllEpics();
    useCloudNotificationsStore.getState().reset();
  });

  it("counts a missing-parent team ask when its provisional row retires, and clears it when restored", async () => {
    const epicId = "team-task";
    const chatId = "chat-team-ask";
    const chat = chatProjection(chatId, {
      title: "Team bot",
      parentId: "not-arrived-parent",
      userId: "owner-1",
      hostId: "host-a",
    });
    warmEpic(epicId, [chat]);
    const handle = __getOpenEpicRegistryForTests().peek(epicId);
    if (handle === null) throw new Error("the team task did not open");
    const chatRecords = { byId: { [chatId]: chat }, allIds: [chatId] };
    const status: ChatMigrationResult = {
      runId: 0,
      quiet: false,
      outcome: "done",
      reason: null,
      kindlessAreUpdating: false,
      chatCreateReadiness: "ready",
      uncheckedChatIds: [],
      setAsideChatIds: [],
      counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
    };
    act(() => {
      handle.store.setState({
        ordinaryTeamCensusHostId: "host-a",
        chatRecords,
        recordStandIns: {
          pendingChatIds: [chatId],
          provisionalChatSourceHosts: {},
        },
        chatRecordListAuthoritative: true,
        hostTransportStatus: "open",
        snapshotLoaded: true,
        accessLost: false,
        permissionRole: "editor",
        chatMigration: {
          generation: "generation-1",
          seq: 1,
          result: status,
          lastFinished: status,
        },
      });
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [
          cloudRow({
            entryId: "team-ask",
            at: 1000,
            epicId,
            entry: { kind: "approval.requested", agentTitle: "Team bot" },
          }),
        ],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
        version: 1,
      });
      useCloudNotificationsStore.setState({ connectionState: "connected" });
    });

    const readings: Array<number | null> = [];
    const observe = (observedEpicId: string, count: number | null): void => {
      if (observedEpicId === epicId) readings.push(count);
    };
    render(<ReadingList epicIds={[epicId]} observe={observe} />);
    await waitFor(() => expect(readings).toEqual([null]));

    const chats = handle.store.getState().chats;
    const records = handle.store.getState().chatRecords;
    act(() => {
      handle.store.setState({ recordStandIns: EMPTY_RECORD_STAND_INS });
    });
    await waitFor(() => expect(readings.at(-1)).toBe(1));

    act(() => {
      handle.store.setState({
        recordStandIns: {
          pendingChatIds: [chatId],
          provisionalChatSourceHosts: {},
        },
      });
    });
    await waitFor(() => expect(readings.at(-1)).toBeNull());

    expect(handle.store.getState().chats).toBe(chats);
    expect(handle.store.getState().chatRecords).toBe(records);
    expect(handle.store.getState().chatMigration.result).toBe(status);
  });

  it("commits one conversation when a task enters, leaves, or swaps within the list", async () => {
    warmEpic("task-a", [
      chatProjection("chat-bot", { chatKind: "bot" }),
      chatProjection("chat-worker", {
        chatKind: "agent",
        parentId: "chat-bot",
      }),
    ]);
    const alpha = __getOpenEpicRegistryForTests().peek("task-a");
    if (alpha === null) throw new Error("task A did not open");
    act(() => {
      alpha.store.setState({ chatRecordListAuthoritative: true });
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [
          cloudRow({
            entryId: "bot",
            at: 1000,
            epicId: "task-a",
            entry: { kind: "approval.requested", agentTitle: "Bot" },
          }),
          cloudRow({
            entryId: "worker",
            at: 999,
            epicId: "task-a",
            entry: { kind: "approval.requested", agentTitle: "Worker" },
          }),
        ],
        summary: { totalCount: 2, unreadCount: 2, attentionCount: 2 },
        version: 1,
      });
      useCloudNotificationsStore.setState({ connectionState: "connected" });
    });
    const readings: Array<number | null> = [];
    const observe = (epicId: string, count: number | null): void => {
      if (epicId === "task-a") readings.push(count);
    };
    const view = render(<ReadingList epicIds={["task-b"]} observe={observe} />);

    view.rerender(
      <ReadingList epicIds={["task-b", "task-a"]} observe={observe} />,
    );
    await waitFor(() => expect(readings).toEqual([1]));

    readings.length = 0;
    view.rerender(<ReadingList epicIds={["task-b"]} observe={observe} />);
    view.rerender(
      <ReadingList epicIds={["task-b", "task-a"]} observe={observe} />,
    );
    await waitFor(() => expect(readings).toEqual([1]));

    readings.length = 0;
    view.rerender(
      <ReadingList epicIds={["task-a", "task-b"]} observe={observe} />,
    );
    await waitFor(() => expect(readings.length).toBeGreaterThan(0));
    expect(readings).toEqual([1]);
  });
});

describe("an unopened task's workers", () => {
  beforeEach(() => {
    useCloudNotificationsStore.getState().reset();
    coolAllEpics();
  });

  afterEach(() => {
    cleanup();
    useCloudNotificationsStore.getState().reset();
  });

  it("counts two workers of one bot as one conversation on the task", () => {
    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: ["first-worker", "second-worker"].map((entryId, index) =>
          cloudRow({
            entryId,
            at: 1000 - index,
            epicId: "task-a",
            entry: {
              kind: "approval.requested",
              agentTitle: entryId,
              workerBot: { chatId: "docs-bot", title: "Docs bot" },
            },
          }),
        ),
        summary: { totalCount: 2, unreadCount: 2, attentionCount: 2 },
        version: 1,
      });
      useCloudNotificationsStore.setState({ connectionState: "connected" });
    });

    const readings: Array<number | null> = [];
    render(
      <ReadingList
        epicIds={["task-a"]}
        observe={(_epicId, count) => {
          readings.push(count);
        }}
      />,
    );

    expect(readings.at(-1)).toBe(1);
  });
});

describe("useNeedsYouConversations", () => {
  beforeEach(() => {
    useCloudNotificationsStore.getState().reset();
    coolAllEpics();
  });

  afterEach(() => {
    cleanup();
    coolAllEpics();
    useCloudNotificationsStore.getState().reset();
  });

  it("holds a worker's request with its bot's, and drops an archived bot's", () => {
    warmEpic("task-a", [
      chatProjection("chat-bot", { chatKind: "bot" }),
      chatProjection("chat-worker", {
        chatKind: "agent",
        parentId: "chat-bot",
      }),
      chatProjection("chat-archived", { chatKind: "bot", archivedAt: 1 }),
    ]);
    const handle = __getOpenEpicRegistryForTests().peek("task-a");
    if (handle === null) throw new Error("task A did not open");
    act(() => {
      handle.store.setState({ chatRecordListAuthoritative: true });
      useCloudNotificationsStore.getState().applySnapshot({
        rows: ["worker", "bot", "archived"].map((entryId, index) =>
          cloudRow({
            entryId,
            at: 1000 - index,
            epicId: "task-a",
            entry: { kind: "approval.requested", agentTitle: entryId },
          }),
        ),
        summary: { totalCount: 3, unreadCount: 3, attentionCount: 3 },
        version: 1,
      });
    });

    const { result } = renderHook(
      () => useNeedsYouConversations(useFiledNeedsYouItems("all")),
      {
        wrapper: (props: { readonly children: ReactNode }) => (
          <NotificationFeedModeContext.Provider value="cloud">
            {props.children}
          </NotificationFeedModeContext.Provider>
        ),
      },
    );

    expect(
      result.current.map((conversation) => [
        conversation.item.row.feedId,
        conversation.items.map((item) => item.row.feedId),
      ]),
    ).toEqual([["cloud:worker", ["cloud:worker", "cloud:bot"]]]);
  });
});
