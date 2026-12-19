import { useLayoutEffect, type ReactNode } from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NotificationFeedModeContext } from "@/lib/notifications/notification-feed-mode-context";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { EMPTY_NOTIFICATION_INDICATOR_STATE } from "@/stores/notifications/notification-indicator-state";
import { chatProjection, coolAllEpics, warmEpic } from "./warm-epic-fixture";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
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
