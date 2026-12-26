import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cloudChatIdOf } from "@traycer/protocol/persistence/chat-sync/cloud-chat-id";
import * as notificationContracts from "@traycer/protocol/host/notifications/contracts";
import type {
  HostNotificationEntry,
  HostNotificationsCloudFeedRowV110,
} from "@traycer/protocol/host/notifications/contracts";
import { NotificationFeedModeContext } from "@/lib/notifications/notification-feed-mode-context";
import { HostRuntimeTestProvider } from "@/lib/host/__tests__/host-runtime-test-provider";
import {
  useConsumeBrowserAttention,
  type BrowserAttentionTarget,
} from "@/hooks/notifications/use-browser-attention";
import { useOpenMobileNotificationCenter } from "@/hooks/notifications/use-open-mobile-notification-center";
import { useNeedsYouPrompts } from "@/stores/task-bots/needs-you-prompts";
import { useNeedsYouItems } from "@/stores/notifications/needs-you-items";
import {
  cloudNotificationFeedId,
  useCloudNotificationsStore,
} from "@/stores/notifications/cloud-notifications-store";
import { __resetHostNotificationsStoreForTests } from "@/stores/notifications/host-notifications-store";
import {
  useAttentionNotificationIds,
  useBlockingAttentionCount,
  useListedNotificationUnreadCounts,
  useMergedNotificationOccurrenceEntries,
  useMergedNotificationRow,
  useMergedNotificationRows,
  useMergedNotificationUnreadCount,
  useRecentNotificationIds,
} from "@/stores/notifications/merged-notifications";

function cloudRow(
  entryId: string,
  updatedAt: number,
  epicId: string,
  settledAt: number | null,
) {
  const entry: HostNotificationEntry = {
    id: entryId,
    updatedAt,
    readAt: settledAt,
    kind: "approval.requested",
    sourceRef: entryId,
    severity: "needs_action",
    outcome: null,
    resolvedAt: settledAt,
    epicId,
    chatId: "chat-1",
    payload: {
      kind: "approval",
      epicId,
      chatId: "chat-1",
      chatTitle: "Checkout",
      taskTitle: "Checkout notifications",
      approvalId: entryId,
    },
  };
  return {
    entryId,
    originHostId: "host-1",
    coalesceKey: `approval:${entryId}`,
    entry,
    presentation: { epicTitle: "Epic", chatTitle: "Checkout" },
  } satisfies HostNotificationsCloudFeedRowV110;
}

function cloudOperationRow(entryId: string): HostNotificationsCloudFeedRowV110 {
  const entry: HostNotificationsCloudFeedRowV110["entry"] = {
    id: entryId,
    updatedAt: 10,
    readAt: null,
    kind: "host.operation.finished",
    sourceRef: "command-2",
    severity: "done",
    outcome: "completed",
    epicId: null,
    chatId: null,
    payload: {
      kind: "testbox_provision",
      operation: "testbox.provision",
      title: "Test box ready",
      message: "Provisioned 1 test box.",
    },
  };
  return {
    entryId,
    originHostId: "host-1",
    coalesceKey: entryId,
    entry,
    presentation: { epicTitle: null, chatTitle: null },
  };
}

describe("shared merged notification projection", () => {
  const wrapper = ({ children }: { readonly children: ReactNode }) =>
    createElement(
      NotificationFeedModeContext.Provider,
      { value: "cloud" },
      children,
    );

  beforeEach(() => {
    __resetHostNotificationsStoreForTests();
    useCloudNotificationsStore.getState().reset();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shares rows across six consumers and skips summary-only renders", () => {
    const parsePayload = vi.spyOn(
      notificationContracts,
      "parseKnownHostNotificationPayloadForKind",
    );
    const first = cloudRow("entry-a", 10, "epic-1", null);
    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [first],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
        version: 1,
      });
    });
    const parsedAtIngress = parsePayload.mock.calls.length;
    const renderConsumer = <T,>(useProjection: () => T) => {
      const renders = { current: 0 };
      const hook = renderHook(
        () => {
          renders.current += 1;
          return {
            rows: useMergedNotificationRows(),
            projection: useProjection(),
          };
        },
        { wrapper },
      );
      return { ...hook, renders };
    };

    const ids = renderConsumer(() =>
      useMergedNotificationRows().map((row) => row.feedId),
    );
    const occurrences = renderConsumer(useMergedNotificationOccurrenceEntries);
    const attention = renderConsumer(useAttentionNotificationIds);
    const blocking = renderConsumer(useBlockingAttentionCount);
    const recent = renderConsumer(useRecentNotificationIds);
    const unreadBySource = renderConsumer(useListedNotificationUnreadCounts);
    const unreadCount = renderHook(() => useMergedNotificationUnreadCount(), {
      wrapper,
    });
    const consumers = [
      ids,
      occurrences,
      attention,
      blocking,
      recent,
      unreadBySource,
    ];

    const firstRows = ids.result.current.rows;
    expect(firstRows).toHaveLength(1);
    expect(
      consumers.every(({ result }) => result.current.rows === firstRows),
    ).toBe(true);
    expect(ids.result.current.projection).toEqual([
      cloudNotificationFeedId("entry-a"),
    ]);
    expect(attention.result.current.projection).toEqual([
      cloudNotificationFeedId("entry-a"),
    ]);
    expect(unreadCount.result.current).toBe(1);
    expect(parsedAtIngress).toBe(1);
    expect(parsePayload).toHaveBeenCalledTimes(1);

    const rowRenders = { current: 0 };
    const row = renderHook(
      () => {
        rowRenders.current += 1;
        return useMergedNotificationRow(cloudNotificationFeedId("entry-a"));
      },
      { wrapper },
    );
    const blockingRenders = { current: 0 };
    const narrowBlocking = renderHook(
      () => {
        blockingRenders.current += 1;
        return useBlockingAttentionCount();
      },
      { wrapper },
    );
    const selectedRow = row.result.current;
    expect(selectedRow?.feedId).toBe(cloudNotificationFeedId("entry-a"));
    expect(selectedRow?.payload).toMatchObject({
      kind: "approval",
      approvalId: "entry-a",
    });
    expect(narrowBlocking.result.current).toBe(1);
    expect(parsePayload).toHaveBeenCalledTimes(1);

    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [structuredClone(first)],
        summary: { totalCount: 2, unreadCount: 2, attentionCount: 2 },
        version: 2,
      });
    });

    expect(unreadCount.result.current).toBe(2);
    expect(occurrences.renders.current).toBe(1);
    expect(consumers.map(({ renders: { current } }) => current)).toEqual([
      1, 1, 1, 1, 1, 1,
    ]);
    expect(
      consumers.every(({ result }) => result.current.rows === firstRows),
    ).toBe(true);
    expect(rowRenders.current).toBe(1);
    expect(blockingRenders.current).toBe(1);
    const lateReader = renderHook(() => useMergedNotificationRows(), {
      wrapper,
    });
    expect(lateReader.result.current).toBe(firstRows);
    expect(parsePayload).toHaveBeenCalledTimes(1);

    const second = cloudRow("entry-b", 20, "epic-1", 20);
    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [structuredClone(first), second],
        summary: { totalCount: 2, unreadCount: 1, attentionCount: 1 },
        version: 3,
      });
    });

    const updatedRows = ids.result.current.rows;
    expect(updatedRows).toHaveLength(2);
    expect(
      consumers.every(({ result }) => result.current.rows === updatedRows),
    ).toBe(true);
    expect(updatedRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ feedId: cloudNotificationFeedId("entry-a") }),
        expect.objectContaining({ feedId: cloudNotificationFeedId("entry-b") }),
      ]),
    );
    expect(ids.result.current.projection).toEqual([
      cloudNotificationFeedId("entry-b"),
      cloudNotificationFeedId("entry-a"),
    ]);
    expect(attention.result.current.projection).toEqual([
      cloudNotificationFeedId("entry-a"),
    ]);
    expect(blocking.result.current.projection).toBe(1);
    expect(unreadBySource.result.current.projection).toEqual({
      cloud: 1,
      cloudServerEnded: 0,
      host: 0,
      appLocal: 0,
    });
    expect(recent.result.current.projection).toEqual([
      cloudNotificationFeedId("entry-b"),
    ]);
    expect(row.result.current).toBe(selectedRow);
    expect(rowRenders.current).toBe(1);
    expect(narrowBlocking.result.current).toBe(1);
    expect(blockingRenders.current).toBe(1);
    expect(parsePayload).toHaveBeenCalledTimes(2);

    const changedFirst = {
      ...first,
      entry: {
        ...first.entry,
        payload: { ...first.entry.payload, approvalId: "approval-a-updated" },
      },
    };
    let parsedAtReplacement = 0;
    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [changedFirst, structuredClone(second)],
        summary: { totalCount: 2, unreadCount: 1, attentionCount: 1 },
        version: 4,
      });
      parsedAtReplacement = parsePayload.mock.calls.length;
    });

    expect(parsedAtReplacement).toBe(3);
    expect(parsePayload).toHaveBeenCalledTimes(3);
    expect(row.result.current?.payload).toMatchObject({
      kind: "approval",
      approvalId: "approval-a-updated",
    });
  });

  it("keeps a task's needs-you prompts stable when another task's row arrives", () => {
    const first = cloudRow("entry-a", 10, "epic-1", null);
    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [first],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
        version: 1,
      });
    });

    const renders = { current: 0 };
    const { result } = renderHook(
      () => {
        renders.current += 1;
        return useNeedsYouPrompts("epic-1");
      },
      { wrapper },
    );
    const liveItemsRenders = { current: 0 };
    const liveItems = renderHook(
      () => {
        liveItemsRenders.current += 1;
        return useNeedsYouItems({ epicId: "epic-1" });
      },
      { wrapper },
    );
    expect(result.current).toEqual([
      {
        epicId: "epic-1",
        chatId: "chat-1",
        reason: "approval",
        workerBotId: null,
      },
    ]);
    const firstItems = liveItems.result.current;
    expect(firstItems).toMatchObject([
      {
        row: { payload: { epicId: "epic-1", chatId: "chat-1" } },
        reason: "approval",
      },
    ]);

    const unrelated = cloudRow("entry-b", 20, "epic-2", null);
    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [structuredClone(first), unrelated],
        summary: { totalCount: 2, unreadCount: 2, attentionCount: 2 },
        version: 2,
      });
    });

    expect(result.current).toEqual([
      {
        epicId: "epic-1",
        chatId: "chat-1",
        reason: "approval",
        workerBotId: null,
      },
    ]);
    expect(renders.current).toBe(1);
    expect(liveItems.result.current).toBe(firstItems);
    expect(liveItemsRenders.current).toBe(1);
  });

  it("shares a nonempty Recent array when an attention-only row arrives", () => {
    const recentRow = cloudRow("entry-recent", 10, "epic-1", 10);
    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [recentRow],
        summary: { totalCount: 1, unreadCount: 0, attentionCount: 0 },
        version: 1,
      });
    });

    const recent = renderHook(() => useRecentNotificationIds(), { wrapper });
    const originalRecent = recent.result.current;
    expect(originalRecent).toEqual([cloudNotificationFeedId("entry-recent")]);

    const attentionRow = cloudRow("entry-attention", 20, "epic-1", null);
    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [structuredClone(recentRow), attentionRow],
        summary: { totalCount: 2, unreadCount: 1, attentionCount: 1 },
        version: 2,
      });
    });

    expect(recent.result.current).toBe(originalRecent);
    const lateRecent = renderHook(() => useRecentNotificationIds(), {
      wrapper,
    });
    expect(lateRecent.result.current).toBe(originalRecent);
  });

  it("keeps occurrence identity on a read marker and replaces it for a new source reference", () => {
    const first = cloudRow("entry-a", 10, "epic-1", null);
    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [first],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
        version: 1,
      });
    });

    const { result } = renderHook(
      () => useMergedNotificationOccurrenceEntries(),
      { wrapper },
    );
    const originalOccurrences = result.current;
    const originalOccurrenceKey = originalOccurrences[0]?.occurrenceKey;
    expect(originalOccurrences).toHaveLength(1);

    act(() => {
      useCloudNotificationsStore.getState().markReadLocally("entry-a", 42);
    });

    expect(result.current).toBe(originalOccurrences);
    expect(result.current[0]?.occurrenceKey).toBe(originalOccurrenceKey);

    const reopened: HostNotificationsCloudFeedRowV110 = {
      ...first,
      entry: { ...first.entry, sourceRef: "same-tick-reopen" },
    };
    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [reopened],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
        version: 2,
      });
    });

    expect(result.current).not.toBe(originalOccurrences);
    expect(result.current[0]?.feedId).toBe(cloudNotificationFeedId("entry-a"));
    expect(result.current[0]?.occurrenceKey).not.toBe(originalOccurrenceKey);
  });

  it("shares task prompt arrays across readers and unrelated task updates", () => {
    const first = cloudRow("entry-a", 10, "epic-1", null);
    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [first],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
        version: 1,
      });
    });

    const firstReader = renderHook(() => useNeedsYouPrompts("epic-1"), {
      wrapper,
    });
    const secondReader = renderHook(() => useNeedsYouPrompts("epic-1"), {
      wrapper,
    });
    const originalPrompts = firstReader.result.current;
    expect(originalPrompts).toHaveLength(1);
    expect(secondReader.result.current).toBe(originalPrompts);

    const unrelated = cloudRow("entry-b", 20, "epic-2", null);
    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [structuredClone(first), unrelated],
        summary: { totalCount: 2, unreadCount: 2, attentionCount: 2 },
        version: 2,
      });
    });

    expect(firstReader.result.current).toBe(originalPrompts);
    expect(secondReader.result.current).toBe(originalPrompts);
    const lateReader = renderHook(() => useNeedsYouPrompts("epic-1"), {
      wrapper,
    });
    expect(lateReader.result.current).toBe(originalPrompts);
  });

  it("keeps A stable when B is cleared after A's marker changes", () => {
    const first = cloudRow("entry-a", 10, "epic-1", null);
    const second = cloudRow("entry-b", 20, "epic-2", null);
    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [first, second],
        summary: { totalCount: 2, unreadCount: 2, attentionCount: 2 },
        version: 1,
      });
    });

    const rowRenders = { current: 0 };
    const rowA = renderHook(
      () => {
        rowRenders.current += 1;
        return useMergedNotificationRow(cloudNotificationFeedId("entry-a"));
      },
      { wrapper },
    );
    const mergedIds = renderHook(
      () => useMergedNotificationRows().map((row) => row.feedId),
      { wrapper },
    );
    const taskRenders = { current: 0 };
    const task = renderHook(
      () => {
        taskRenders.current += 1;
        return useNeedsYouPrompts("epic-1");
      },
      { wrapper },
    );
    const initialRowA = rowA.result.current;
    expect(initialRowA?.readAt).toBeNull();
    expect(mergedIds.result.current).toEqual([
      cloudNotificationFeedId("entry-b"),
      cloudNotificationFeedId("entry-a"),
    ]);
    expect(task.result.current).toHaveLength(1);
    expect(task.result.current[0]).toMatchObject({
      epicId: "epic-1",
      chatId: "chat-1",
      reason: "approval",
    });

    act(() => {
      useCloudNotificationsStore.getState().markReadLocally("entry-a", 42);
    });
    const readRowA = rowA.result.current;
    const readTaskPrompt = task.result.current;
    expect(readRowA).not.toBe(initialRowA);
    expect(readRowA?.readAt).toBe(42);
    expect(rowRenders.current).toBe(2);
    const taskRenderCountAfterARead = taskRenders.current;

    const state = useCloudNotificationsStore.getState();
    act(() => {
      state.confirmEntryClearOverlay({
        entryId: "entry-b",
        version: 2,
        accountId: state.accountId,
        overlayEpoch: state.overlayEpoch,
      });
    });

    expect(rowA.result.current).toBe(readRowA);
    expect(task.result.current).toBe(readTaskPrompt);
    expect(task.result.current).toHaveLength(1);
    expect(mergedIds.result.current).toEqual([
      cloudNotificationFeedId("entry-a"),
    ]);
    expect(rowRenders.current).toBe(2);
    expect(taskRenders.current).toBe(taskRenderCountAfterARead);
  });

  it("keeps a row whose chat id the cloud shortens, without parsing it again", () => {
    const parsePayload = vi.spyOn(
      notificationContracts,
      "parseKnownHostNotificationPayloadForKind",
    );
    const chatId = `${"a".repeat(36)}-phase-conversation`;
    const base = cloudRow("entry-a", 10, "epic-1", null);
    const row = {
      ...base,
      entry: {
        ...base.entry,
        chatId,
        payload: { ...base.entry.payload, chatId },
      },
    };
    const summary = { totalCount: 1, unreadCount: 1, attentionCount: 1 };
    const receive = (version: number) => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [structuredClone(row)],
        summary,
        version,
      });
      return Object.values(useCloudNotificationsStore.getState().rows);
    };

    const [first] = receive(1);
    expect(first?.entry.chatId).toBe(cloudChatIdOf(chatId));
    const [second] = receive(2);
    expect(second).toBe(first);
    expect(parsePayload).toHaveBeenCalledTimes(1);
  });

  it("parses a future host operation once at ingress, not on marker-only updates", () => {
    const parseCommon = vi.spyOn(
      notificationContracts,
      "parseHostOperationCommonPayload",
    );
    const operation = cloudOperationRow("testbox.provision:command-2");
    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [operation],
        summary: { totalCount: 1, unreadCount: 0, attentionCount: 0 },
        version: 1,
      });
    });

    expect(parseCommon).toHaveBeenCalledTimes(1);
    const { result } = renderHook(() => useMergedNotificationRows(), {
      wrapper,
    });
    expect(result.current).toHaveLength(1);
    expect(result.current[0]).toMatchObject({
      title: "Test box ready",
      body: "Provisioned 1 test box.",
    });
    expect(parseCommon).toHaveBeenCalledTimes(1);

    act(() => {
      useCloudNotificationsStore
        .getState()
        .markReadLocally("testbox.provision:command-2", 42);
    });

    expect(result.current[0]?.readAt).toBe(42);
    expect(parseCommon).toHaveBeenCalledTimes(1);
  });

  it("keeps browser consumption and mobile center subscribers stable across a same-count version bump", () => {
    const first = cloudRow("entry-a", 10, "epic-1", null);
    const summary = { totalCount: 2, unreadCount: 2, attentionCount: 1 };
    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [first],
        summary,
        version: 1,
      });
    });

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const wrapper = ({ children }: { readonly children: ReactNode }) =>
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(
          NotificationFeedModeContext.Provider,
          { value: "cloud" },
          createElement(HostRuntimeTestProvider, null, children),
        ),
      );
    const target: BrowserAttentionTarget = {
      epicId: "epic-1",
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
    };
    const browserRenders = { current: 0 };
    renderHook(
      () => {
        browserRenders.current += 1;
        useConsumeBrowserAttention(target, false);
      },
      { wrapper },
    );
    const mobileRenders = { current: 0 };
    renderHook(
      () => {
        mobileRenders.current += 1;
        return useOpenMobileNotificationCenter();
      },
      { wrapper },
    );

    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [structuredClone(first)],
        summary,
        version: 2,
      });
    });

    expect(browserRenders.current).toBe(1);
    expect(mobileRenders.current).toBe(1);
  });
});
