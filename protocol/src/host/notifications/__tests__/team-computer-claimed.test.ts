import { describe, expect, it } from "vitest";
import {
  hostNotificationCloudEntrySchemaV217,
  hostNotificationsCloudFeedSubscribeServerFrameSchemaV116,
  hostNotificationsCloudFeedSubscribeServerFrameSchemaV117,
  visibleHostNotificationKinds,
} from "@traycer/protocol/host/notifications/host-notifications";
import { formatHostNotificationPresentation } from "@traycer/protocol/host/notifications/presentation";

const CLAIMED = {
  kind: "team_computer_claimed",
  environmentId: "env_00000000000000000000000000",
  teamName: "Acme",
  claimantName: "Robin Lee",
  computerName: "Studio Mac",
} as const;

function entry(payload: unknown): Record<string, unknown> {
  return {
    id: "entry-1",
    updatedAt: 10,
    readAt: null,
    epicId: null,
    chatId: null,
    kind: "team.computer.claimed",
    sourceRef: null,
    severity: "info",
    outcome: "completed",
    payload,
  };
}

describe("team.computer.claimed", () => {
  it.each([
    [
      "the computer's name",
      CLAIMED,
      "Robin Lee claimed Studio Mac",
      "It no longer belongs to Acme.",
    ],
    [
      "no computer name",
      { ...CLAIMED, computerName: null },
      "Robin Lee claimed a computer",
      "It no longer belongs to Acme.",
    ],
    [
      "a payload this build cannot read",
      { ...CLAIMED, claimantName: 7 },
      "A computer was claimed",
      "It no longer belongs to the team.",
    ],
  ])("says who claimed it with %s", (_label, payload, title, body) => {
    expect(
      formatHostNotificationPresentation(
        hostNotificationCloudEntrySchemaV217.parse(entry(payload)),
      ),
    ).toEqual({ title, body });
  });

  it("rides cloudFeed from @1.17, and the released @1.16 frame refuses it", () => {
    const frame = {
      kind: "snapshot",
      hasBinaryPayload: false,
      connectionState: "connected",
      version: 1,
      rows: [
        {
          entryId: "entry-1",
          originHostId: "00000000-0000-0000-0000-000000000000",
          coalesceKey: "team.computer.claimed:1",
          entry: entry(CLAIMED),
          presentation: { epicTitle: null, chatTitle: null },
        },
      ],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
    };
    expect(
      hostNotificationsCloudFeedSubscribeServerFrameSchemaV117.safeParse(frame)
        .success,
    ).toBe(true);
    expect(
      hostNotificationsCloudFeedSubscribeServerFrameSchemaV116.safeParse(frame)
        .success,
    ).toBe(false);
    const surface = {
      method: "host.notifications.cloudFeed.subscribe",
    } as const;
    expect(
      visibleHostNotificationKinds(surface, { major: 1, minor: 16 }),
    ).not.toContain("team.computer.claimed");
    expect(
      visibleHostNotificationKinds(surface, { major: 1, minor: 17 }),
    ).toContain("team.computer.claimed");
  });
});
