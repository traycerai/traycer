import { describe, expect, it } from "vitest";
import {
  hostNotificationCloudEntrySchemaV213,
  hostNotificationsCloudFeedSubscribeServerFrameSchemaV112,
  hostNotificationsCloudFeedSubscribeServerFrameSchemaV113,
  visibleHostNotificationKinds,
} from "@traycer/protocol/host/notifications/host-notifications";
import { hostNotificationTaskMoveEndedPayloadSchema } from "@traycer/protocol/host/notifications/payloads";
import { formatHostNotificationPresentation } from "@traycer/protocol/host/notifications/presentation";

const ENDED = {
  kind: "task_move_ended",
  to: "team",
  endReason: "moved",
  readerLostAccess: false,
} as const;

function endedEntry(payload: unknown): Record<string, unknown> {
  return {
    id: "entry-1",
    updatedAt: 10,
    readAt: null,
    epicId: "task-1",
    chatId: null,
    kind: "task.move.ended",
    sourceRef: null,
    severity: "info",
    outcome: "completed",
    payload,
  };
}

describe("task.move.ended", () => {
  it("refuses an account id in its payload", () => {
    expect(
      hostNotificationTaskMoveEndedPayloadSchema.safeParse({
        ...ENDED,
        userId: "user-1",
      }).success,
    ).toBe(false);
  });

  it.each([
    ["moved", "Task moved"],
    ["cancelled", "Task move cancelled"],
    ["declined", "Task move declined"],
    ["expired", "Task move request expired"],
    ["auto-cancelled", "Task move cancelled"],
  ] as const)("titles a move that ended %s", (endReason, title) => {
    const entry = hostNotificationCloudEntrySchemaV213.parse(
      endedEntry({ ...ENDED, endReason }),
    );
    expect(formatHostNotificationPresentation(entry).title).toBe(title);
  });

  it("explains that an auto-cancelled task stayed where it was", () => {
    const entry = hostNotificationCloudEntrySchemaV213.parse(
      endedEntry({ ...ENDED, endReason: "auto-cancelled" }),
    );
    expect(formatHostNotificationPresentation(entry).body).toBe(
      "It could not finish, so the task stayed where it was",
    );
  });

  it("names where it went to a reader who lost access", () => {
    for (const [to, body] of [
      ["team", "It moved to another team"],
      ["personal", "It moved to another person"],
    ] as const) {
      const entry = hostNotificationCloudEntrySchemaV213.parse(
        endedEntry({ ...ENDED, to, readerLostAccess: true }),
      );
      expect(formatHostNotificationPresentation(entry)).toEqual({
        title: "Task moved",
        body,
      });
    }
  });

  it("says only that a move ended when the payload does not parse", () => {
    const entry = hostNotificationCloudEntrySchemaV213.parse(
      endedEntry({ ...ENDED, endReason: "paused" }),
    );
    expect(formatHostNotificationPresentation(entry).title).toBe(
      "Task move ended",
    );
  });

  it("rides cloudFeed @1.13 only, hidden from older subscribers", () => {
    const frame = {
      kind: "snapshot",
      hasBinaryPayload: false,
      connectionState: "connected",
      version: 1,
      rows: [
        {
          entryId: "entry-1",
          originHostId: "00000000-0000-0000-0000-000000000000",
          coalesceKey: "task-move:1",
          entry: endedEntry(ENDED),
          presentation: { epicTitle: null, chatTitle: null },
        },
      ],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
    };
    expect(
      hostNotificationsCloudFeedSubscribeServerFrameSchemaV113.safeParse(frame)
        .success,
    ).toBe(true);
    expect(
      hostNotificationsCloudFeedSubscribeServerFrameSchemaV112.safeParse(frame)
        .success,
    ).toBe(false);
    const surface = {
      method: "host.notifications.cloudFeed.subscribe",
    } as const;
    expect(
      visibleHostNotificationKinds(surface, { major: 1, minor: 12 }),
    ).not.toContain("task.move.requested");
    expect(
      visibleHostNotificationKinds(surface, { major: 1, minor: 13 }),
    ).toContain("task.move.requested");
  });
});
