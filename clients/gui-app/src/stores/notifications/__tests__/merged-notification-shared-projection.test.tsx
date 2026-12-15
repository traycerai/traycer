import { createElement, type ReactNode } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as notificationContracts from "@traycer/protocol/host/notifications/contracts";
import type {
  HostNotificationEntry,
  HostNotificationsCloudFeedRowV110,
} from "@traycer/protocol/host/notifications/contracts";
import { NotificationFeedModeContext } from "@/lib/notifications/notification-feed-mode-context";
import { useNeedsYouPrompts } from "@/stores/task-bots/needs-you-prompts";
import {
  cloudNotificationFeedId,
  useCloudNotificationsStore,
} from "@/stores/notifications/cloud-notifications-store";
import { __resetHostNotificationsStoreForTests } from "@/stores/notifications/host-notifications-store";
import {
  useAttentionNotificationIds,
  useBlockingAttentionCount,
  useListedNotificationUnreadCounts,
  useMergedNotificationIds,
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
): HostNotificationsCloudFeedRowV110 {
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

    const ids = renderConsumer(useMergedNotificationIds);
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
      useCloudNotificationsStore.setState({
        summary: { totalCount: 2, unreadCount: 2, attentionCount: 2 },
      });
    });

    expect(unreadCount.result.current).toBe(2);
    expect(consumers.map(({ renders: { current } }) => current)).toEqual([
      1, 1, 1, 1, 1, 1,
    ]);
    expect(
      consumers.every(({ result }) => result.current.rows === firstRows),
    ).toBe(true);
    expect(rowRenders.current).toBe(1);
    expect(blockingRenders.current).toBe(1);

    const second = cloudRow("entry-b", 20, "epic-1", 20);
    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [structuredClone(first), second],
        summary: { totalCount: 2, unreadCount: 1, attentionCount: 1 },
        version: 2,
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
      host: 0,
      appLocal: 0,
      global: 0,
    });
    expect(recent.result.current.projection).toEqual([
      cloudNotificationFeedId("entry-b"),
    ]);
    expect(row.result.current).toBe(selectedRow);
    expect(rowRenders.current).toBe(1);
    expect(narrowBlocking.result.current).toBe(1);
    expect(blockingRenders.current).toBe(1);
    expect(parsePayload).toHaveBeenCalledTimes(2);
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
    expect(result.current).toEqual([
      { epicId: "epic-1", chatId: "chat-1", reason: "approval" },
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
      { epicId: "epic-1", chatId: "chat-1", reason: "approval" },
    ]);
    expect(renders.current).toBe(1);
  });
});
