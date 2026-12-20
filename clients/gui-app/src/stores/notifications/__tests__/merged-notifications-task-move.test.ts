import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostNotificationsCloudFeedRowV113 } from "@traycer/protocol/host/notifications/contracts";
import { classifyNotificationLifecycle } from "@/lib/notifications/notification-lifecycle";
import {
  EVERY_SEVERITY_COUNTED,
  notificationCountsTowardUnread,
} from "@/lib/notifications/notification-count-gate";
import {
  routeNotification,
  type NotificationNavigate,
} from "@/lib/notifications/payload";
import { rowFromCloudFeedRow } from "@/stores/notifications/merged-notifications";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";

const MOVE_ID = "6f1c2a4e-8d3b-4c5a-9e7f-0a1b2c3d4e5f";

function moveRow(
  kind: "task.move.requested" | "task.move.ended",
  payload: Record<string, unknown>,
): HostNotificationsCloudFeedRowV113 {
  return {
    entryId: `${kind}-1`,
    originHostId: "00000000-0000-0000-0000-000000000000",
    coalesceKey: `task-move:${MOVE_ID}`,
    entry: {
      id: `${kind}-1`,
      updatedAt: 300,
      readAt: null,
      kind,
      sourceRef: null,
      severity: kind === "task.move.requested" ? "needs_action" : "info",
      outcome: "completed",
      epicId: "task-1",
      chatId: null,
      payload,
    },
    presentation: { epicTitle: "Checkout latency", chatTitle: null },
  };
}

afterEach(() => {
  useTaskMoveDialogStore.setState(
    useTaskMoveDialogStore.getInitialState(),
    true,
  );
});

describe("a task move's notification rows", () => {
  it("asks for an answer and opens the request over its task", () => {
    const row = rowFromCloudFeedRow(
      moveRow("task.move.requested", {
        kind: "task_move_requested",
        moveId: MOVE_ID,
      }),
    );
    expect(row.title).toBe("Take over “Checkout latency”?");
    expect(row.payload).toEqual({
      kind: "taskMoveRequest",
      epicId: "task-1",
      moveId: MOVE_ID,
    });
    expect(classifyNotificationLifecycle(row)).toEqual({
      section: "attention",
      tier: "invitation",
    });
    // Unlike an invitation, it waits for an answer: it counts on the bell.
    expect(
      notificationCountsTowardUnread(
        {
          plane: "feed",
          kind: "task.move.requested",
          severity: "needs_action",
        },
        EVERY_SEVERITY_COUNTED,
      ),
    ).toBe(true);

    if (row.payload === null) throw new Error("no payload");
    const navigate: NotificationNavigate = vi.fn();
    routeNotification(navigate, row.payload, 1);
    expect(useTaskMoveDialogStore.getState().acceptTarget).toEqual({
      taskId: "task-1",
      moveId: MOVE_ID,
      taskTitle: null,
      atOverview: false,
    });
  });

  it.each([
    ["moved", "Task moved. "],
    ["cancelled", "Task move cancelled. "],
    ["declined", "Task move declined. "],
    ["expired", "Task move request expired. "],
    ["auto-cancelled", "Task move cancelled. "],
  ] as const)(
    "says a move that ended %s under the task's name, as news that opens the task",
    (endReason, reason) => {
      const row = rowFromCloudFeedRow(
        moveRow("task.move.ended", {
          kind: "task_move_ended",
          moveId: MOVE_ID,
          to: "team",
          endReason,
        }),
      );
      expect(row.title).toBe("Checkout latency");
      expect(row.body.startsWith(reason)).toBe(true);
      expect(row.payload).toEqual({ kind: "epic", epicId: "task-1" });
      expect(classifyNotificationLifecycle(row)).toEqual({
        section: "recent",
      });
    },
  );

  it("gives a reader who lost access a neutral line and no click target", () => {
    const row = rowFromCloudFeedRow(
      moveRow("task.move.ended", {
        kind: "task_move_ended",
        moveId: MOVE_ID,
        to: "team",
        endReason: "moved",
        readerLostAccess: true,
      }),
    );
    expect(row.title).toBe("Checkout latency");
    expect(row.body).toBe("Task moved. It moved to another team");
    expect(row.payload).toBeNull();
  });
});
