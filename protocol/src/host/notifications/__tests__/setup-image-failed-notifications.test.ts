import { describe, expect, it } from "vitest";
import {
  hostNotificationCloudEntrySchemaV214,
  hostNotificationsCloudFeedSubscribeServerFrameSchemaV113,
  hostNotificationsCloudFeedSubscribeServerFrameSchemaV114,
  visibleHostNotificationKinds,
} from "@traycer/protocol/host/notifications/host-notifications";
import { hostNotificationSetupImageFailedPayloadSchema } from "@traycer/protocol/host/notifications/payloads";
import { formatHostNotificationPresentation } from "@traycer/protocol/host/notifications/presentation";

const ORIGIN = {
  epicId: "task-1",
  chatId: "chat-1",
  hostId: "host-1",
  surface: "chat",
} as const;

const FAILED = {
  kind: "setup_image_failed",
  environmentId: "env_00000000000000000000000000",
  os: "windows",
  versionNumber: 4,
  origin: ORIGIN,
} as const;

function failedEntry(payload: unknown): Record<string, unknown> {
  return {
    id: "entry-1",
    updatedAt: 10,
    readAt: null,
    epicId: "task-1",
    chatId: "chat-1",
    kind: "setup.image.failed",
    sourceRef: null,
    severity: "failure",
    outcome: "errored",
    payload,
  };
}

function bodyOf(payload: unknown): string {
  return formatHostNotificationPresentation(
    hostNotificationCloudEntrySchemaV214.parse(failedEntry(payload)),
  ).body;
}

describe("setup.image.failed", () => {
  it.each([
    ["the whole payload", FAILED],
    ["no version number", { ...FAILED, versionNumber: null }],
    ["no origin chat", { ...FAILED, origin: null }],
  ])("accepts %s", (_label, payload) => {
    expect(
      hostNotificationSetupImageFailedPayloadSchema.parse(payload),
    ).toEqual(payload);
  });

  it.each([
    ["an account id", { ...FAILED, userId: "user-1" }],
    [
      "an account id in its origin",
      { ...FAILED, origin: { ...ORIGIN, userId: "user-1" } },
    ],
    ["no system", { ...FAILED, os: undefined }],
    ["a system that is neither linux nor windows", { ...FAILED, os: "macos" }],
  ])("refuses %s", (_label, payload) => {
    expect(
      hostNotificationSetupImageFailedPayloadSchema.safeParse(payload).success,
    ).toBe(false);
  });

  it("names the saved version and says nothing changed", () => {
    expect(bodyOf(FAILED)).toBe(
      "Setup v4 is saved, but its image did not build. Nothing has changed on any sandbox.",
    );
  });

  it("says your setup when the version has no number", () => {
    expect(bodyOf({ ...FAILED, versionNumber: null })).toBe(
      "Your setup is saved, but its image did not build. Nothing has changed on any sandbox.",
    );
  });

  it("rides cloudFeed @1.14 only, hidden from older subscribers", () => {
    const frame = {
      kind: "snapshot",
      hasBinaryPayload: false,
      connectionState: "connected",
      version: 1,
      rows: [
        {
          entryId: "entry-1",
          originHostId: "00000000-0000-0000-0000-000000000000",
          coalesceKey: "setup-image-failed:build-1",
          entry: failedEntry(FAILED),
          presentation: { epicTitle: null, chatTitle: null },
        },
      ],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
    };
    expect(
      hostNotificationsCloudFeedSubscribeServerFrameSchemaV114.safeParse(frame)
        .success,
    ).toBe(true);
    expect(
      hostNotificationsCloudFeedSubscribeServerFrameSchemaV113.safeParse(frame)
        .success,
    ).toBe(false);
    const surface = {
      method: "host.notifications.cloudFeed.subscribe",
    } as const;
    expect(
      visibleHostNotificationKinds(surface, { major: 1, minor: 13 }),
    ).not.toContain("setup.image.failed");
    expect(
      visibleHostNotificationKinds(surface, { major: 1, minor: 14 }),
    ).toContain("setup.image.failed");
  });
});
