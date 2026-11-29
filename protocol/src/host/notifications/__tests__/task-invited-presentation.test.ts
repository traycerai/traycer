import { describe, expect, it } from "vitest";
import {
  formatHostNotificationPresentation,
  hostNotificationCloudEntrySchemaV29,
} from "@traycer/protocol/host/notifications/contracts";

const ENTRY = {
  id: "task-invited-1",
  updatedAt: 1_700_000_000_000,
  readAt: null,
  sourceRef: "invite-1",
  epicId: "task-1",
  chatId: null,
  kind: "task.invited",
  severity: "needs_action",
  outcome: "completed",
} as const;

function taskInvitedEntry(payload: Record<string, unknown>) {
  return hostNotificationCloudEntrySchemaV29.parse({ ...ENTRY, payload });
}

describe("task.invited presentation", () => {
  it("names the inviter and the task", () => {
    expect(
      formatHostNotificationPresentation(
        taskInvitedEntry({
          kind: "task_invited",
          taskId: "task-1",
          taskTitle: "Design review",
          invitationId: "invite-1",
          inviterName: "Ada",
        }),
      ),
    ).toEqual({
      title: "Invited to a task",
      body: "Ada invited you to Design review.",
    });
  });

  it("uses the generic copy when the payload is malformed", () => {
    expect(
      formatHostNotificationPresentation(
        taskInvitedEntry({ kind: "task_invited" }),
      ),
    ).toEqual({
      title: "Invited to a task",
      body: "You were given access to a task.",
    });
  });
});
