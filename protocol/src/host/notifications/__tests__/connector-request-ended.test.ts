import { describe, expect, it } from "vitest";
import {
  hostNotificationCloudEntrySchemaV214,
  hostNotificationCloudEntrySchemaV215,
  hostNotificationsCloudFeedSubscribeServerFrameSchemaV114,
  hostNotificationsCloudFeedSubscribeServerFrameSchemaV115,
  visibleHostNotificationKinds,
} from "@traycer/protocol/host/notifications/host-notifications";
import { hostNotificationConnectorRequestEndedPayloadSchema } from "@traycer/protocol/host/notifications/payloads";
import { formatHostNotificationPresentation } from "@traycer/protocol/host/notifications/presentation";

const ENDED = {
  kind: "connector_request_ended",
  environmentId: "env_00000000000000000000000000",
  teamName: null,
  service: "github",
  accountName: "globex",
  outcome: "connected",
} as const;

function entry(payload: unknown): Record<string, unknown> {
  return {
    id: "entry-1",
    updatedAt: 10,
    readAt: null,
    epicId: null,
    chatId: null,
    kind: "connector.request.ended",
    sourceRef: null,
    severity: "done",
    outcome: "completed",
    payload,
  };
}

describe("connector.request.ended", () => {
  it.each([
    ["Personal", ENDED],
    ["a team", { ...ENDED, teamName: "Acme" }],
  ])("accepts %s", (_label, payload) => {
    expect(
      hostNotificationConnectorRequestEndedPayloadSchema.parse(payload),
    ).toEqual(payload);
  });

  it.each([
    ["an account id", { ...ENDED, userId: "user-1" }],
    ["an outcome it does not know", { ...ENDED, outcome: "expired" }],
    ["a service it does not know", { ...ENDED, service: "gitlab" }],
    ["no team name", { ...ENDED, teamName: undefined }],
  ])("refuses %s", (_label, payload) => {
    expect(
      hostNotificationConnectorRequestEndedPayloadSchema.safeParse(payload)
        .success,
    ).toBe(false);
  });

  it.each([
    ["connected", null, "globex is connected", "GitHub · Personal"],
    ["approved", null, "globex was approved", "GitHub · Personal"],
    ["declined", null, "globex wasn’t approved", "GitHub · Personal"],
    ["connected", "Acme", "globex is connected", "GitHub · Acme"],
    ["approved", "Acme", "globex was approved", "GitHub · Acme"],
    ["declined", "Acme", "globex wasn’t approved", "GitHub · Acme"],
  ])("says %s in team %j", (outcome, teamName, title, body) => {
    expect(
      formatHostNotificationPresentation(
        hostNotificationCloudEntrySchemaV215.parse(
          entry({ ...ENDED, outcome, teamName }),
        ),
      ),
    ).toEqual({ title, body });
  });

  it("rides cloudFeed @1.15 only, and the frozen @1.14 schemas refuse it", () => {
    const frame = {
      kind: "snapshot",
      hasBinaryPayload: false,
      connectionState: "connected",
      version: 1,
      rows: [
        {
          entryId: "entry-1",
          originHostId: "00000000-0000-0000-0000-000000000000",
          coalesceKey: "connector.request.ended:1",
          entry: entry(ENDED),
          presentation: { epicTitle: null, chatTitle: null },
        },
      ],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
    };
    expect(
      hostNotificationsCloudFeedSubscribeServerFrameSchemaV115.safeParse(frame)
        .success,
    ).toBe(true);
    expect(
      hostNotificationsCloudFeedSubscribeServerFrameSchemaV114.safeParse(frame)
        .success,
    ).toBe(false);
    expect(
      hostNotificationCloudEntrySchemaV214.safeParse(entry(ENDED)).success,
    ).toBe(false);
    const surface = {
      method: "host.notifications.cloudFeed.subscribe",
    } as const;
    expect(
      visibleHostNotificationKinds(surface, { major: 1, minor: 14 }),
    ).not.toContain("connector.request.ended");
    expect(
      visibleHostNotificationKinds(surface, { major: 1, minor: 15 }),
    ).toContain("connector.request.ended");
  });
});
