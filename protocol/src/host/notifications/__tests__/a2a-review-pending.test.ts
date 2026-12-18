import { describe, expect, it } from "vitest";
import {
  hiddenHostNotificationKinds,
  hostNotificationCloudEntrySchemaV211,
  hostNotificationCloudEntrySchemaV212,
  hostNotificationsCloudFeedSubscribeServerFrameSchemaV111,
  hostNotificationsCloudFeedSubscribeServerFrameSchemaV112,
  visibleHostNotificationKinds,
  type HostNotificationCloudEntryV212,
  type HostNotificationsSurface,
} from "@traycer/protocol/host/notifications/host-notifications";
import {
  hostNotificationA2aReviewPendingPayloadSchema,
  parseKnownHostNotificationPayloadForKind,
} from "@traycer/protocol/host/notifications/payloads";
import {
  a2aReviewPendingTitle,
  formatHostNotificationPresentation,
} from "@traycer/protocol/host/notifications/presentation";

const PAYLOAD = {
  kind: "a2a_review_pending",
  environmentId: "environment-secret-1",
  pendingCount: 3,
  revision: 7,
} as const;

function entryWith(payload: unknown): HostNotificationCloudEntryV212 {
  return hostNotificationCloudEntrySchemaV212.parse({
    id: "entry-1",
    updatedAt: 10,
    readAt: null,
    epicId: null,
    chatId: null,
    kind: "a2a.review.pending",
    sourceRef: null,
    severity: "needs_action",
    outcome: "completed",
    payload,
  });
}

describe("a2a_review_pending payload", () => {
  it.each(["comment", "body", "sender", "bot", "userId"])(
    "refuses an extra %s field",
    (field) => {
      expect(
        hostNotificationA2aReviewPendingPayloadSchema.safeParse({
          ...PAYLOAD,
          [field]: "leaked",
        }).success,
      ).toBe(false);
    },
  );

  it.each([
    ["a negative count", { pendingCount: -1 }],
    ["a fractional count", { pendingCount: 1.5 }],
    ["a negative revision", { revision: -1 }],
    ["an empty environment id", { environmentId: "" }],
  ] as const)("refuses %s", (_name, override) => {
    expect(
      hostNotificationA2aReviewPendingPayloadSchema.safeParse({
        ...PAYLOAD,
        ...override,
      }).success,
    ).toBe(false);
  });

  it("is read only for its own notification kind", () => {
    expect(
      parseKnownHostNotificationPayloadForKind("a2a.review.pending", PAYLOAD),
    ).toEqual(PAYLOAD);
    expect(
      parseKnownHostNotificationPayloadForKind("a2a.review.decided", PAYLOAD),
    ).toBeNull();
  });
});

describe("a2a.review.pending presentation", () => {
  it.each([
    [0, "0 messages waiting for your team's review"],
    [1, "1 message waiting for your team's review"],
    [3, "3 messages waiting for your team's review"],
  ] as const)("titles a count of %s", (pendingCount, title) => {
    expect(
      formatHostNotificationPresentation(
        entryWith({ ...PAYLOAD, pendingCount }),
      ),
    ).toMatchObject({
      title,
      body: "Open the review queue to approve or reject them",
    });
  });

  it("says only that messages wait when the payload does not parse", () => {
    expect(
      formatHostNotificationPresentation(
        entryWith({ kind: "a2a_review_pending", pendingCount: "many" }),
      ),
    ).toMatchObject({
      title: "Messages waiting for your team's review",
      body: "Open the review queue to approve or reject them",
    });
  });

  it("names the team a reader supplies", () => {
    expect(a2aReviewPendingTitle(2, "Acme")).toBe(
      "2 messages waiting for Acme's review",
    );
    expect(a2aReviewPendingTitle(1, "Acme")).toBe(
      "1 message waiting for Acme's review",
    );
    expect(a2aReviewPendingTitle(null, "Acme")).toBe(
      "Messages waiting for Acme's review",
    );
  });

  it("never puts an id from the payload into the copy", () => {
    const { title, body } = formatHostNotificationPresentation(
      entryWith(PAYLOAD),
    );
    expect(title).not.toContain(PAYLOAD.environmentId);
    expect(body).not.toContain(PAYLOAD.environmentId);
  });
});

describe("a2a.review.pending is cloud-only: cloudFeed@1.12 and later, every other surface hides it", () => {
  const ENTRY = {
    id: "a2a-review-pending-1",
    updatedAt: 1_700_000_000_000,
    readAt: null,
    epicId: null,
    chatId: null,
    kind: "a2a.review.pending" as const,
    sourceRef: null,
    severity: "needs_action" as const,
    outcome: "completed" as const,
    payload: PAYLOAD,
  };

  it("parses on the V212 entry union and is refused by V211", () => {
    expect(hostNotificationCloudEntrySchemaV212.safeParse(ENTRY).success).toBe(
      true,
    );
    expect(hostNotificationCloudEntrySchemaV211.safeParse(ENTRY).success).toBe(
      false,
    );
  });

  it("rides a @1.12 frame and is refused on a @1.11 frame", () => {
    const frame = {
      kind: "snapshot",
      hasBinaryPayload: false,
      connectionState: "connected",
      version: 1,
      rows: [
        {
          entryId: "entry-1",
          originHostId: "00000000-0000-0000-0000-000000000000",
          coalesceKey: "a2a-review-queue:environment-secret-1",
          entry: ENTRY,
          presentation: { epicTitle: null, chatTitle: null },
        },
      ],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
    };
    expect(
      hostNotificationsCloudFeedSubscribeServerFrameSchemaV112.safeParse(frame)
        .success,
    ).toBe(true);
    expect(
      hostNotificationsCloudFeedSubscribeServerFrameSchemaV111.safeParse(frame)
        .success,
    ).toBe(false);
  });

  it("is hidden at cloudFeed @1.11 and visible from @1.12", () => {
    const surface: HostNotificationsSurface = {
      method: "host.notifications.cloudFeed.subscribe",
    };
    const at11 = { major: 1, minor: 11 };
    expect(visibleHostNotificationKinds(surface, at11)).not.toContain(
      "a2a.review.pending",
    );
    expect(hiddenHostNotificationKinds(surface, at11)).toContain(
      "a2a.review.pending",
    );
    for (const minor of [12, 13]) {
      const version = { major: 1, minor };
      expect(visibleHostNotificationKinds(surface, version)).toContain(
        "a2a.review.pending",
      );
      expect(hiddenHostNotificationKinds(surface, version)).not.toContain(
        "a2a.review.pending",
      );
    }
  });

  it("stays hidden on list @2.7 and feed @1.11", () => {
    for (const { surface, version } of [
      {
        surface: { method: "host.notifications.list" } as const,
        version: { major: 2, minor: 7 },
      },
      {
        surface: { method: "host.notifications.feed.subscribe" } as const,
        version: { major: 1, minor: 11 },
      },
    ]) {
      expect(visibleHostNotificationKinds(surface, version)).not.toContain(
        "a2a.review.pending",
      );
      expect(hiddenHostNotificationKinds(surface, version)).toContain(
        "a2a.review.pending",
      );
    }
  });
});
