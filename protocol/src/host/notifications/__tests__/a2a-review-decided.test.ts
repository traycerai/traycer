import { describe, expect, it } from "vitest";
import {
  hostNotificationCloudEntrySchemaV211,
  type HostNotificationCloudEntryV211,
} from "@traycer/protocol/host/notifications/host-notifications";
import {
  hostNotificationA2aReviewDecidedPayloadSchema,
  parseKnownHostNotificationPayloadForKind,
} from "@traycer/protocol/host/notifications/payloads";
import { formatHostNotificationPresentation } from "@traycer/protocol/host/notifications/presentation";

const PAYLOAD = {
  kind: "a2a_review_decided",
  reviewId: "review-secret-1",
  decision: "approved",
  epicId: "epic-secret-1",
  chatId: "chat-secret-1",
  hostId: "host-secret-1",
  surface: "chat",
} as const;

function entryWith(payload: unknown): HostNotificationCloudEntryV211 {
  return hostNotificationCloudEntrySchemaV211.parse({
    id: "entry-1",
    updatedAt: 10,
    readAt: null,
    epicId: "epic-secret-1",
    chatId: "chat-secret-1",
    kind: "a2a.review.decided",
    sourceRef: "a2a-review:review-secret-1",
    severity: "info",
    outcome: "completed",
    payload,
  });
}

describe("a2a_review_decided payload", () => {
  it.each(["comment", "body", "message", "userId"])(
    "refuses an extra %s field",
    (field) => {
      expect(
        hostNotificationA2aReviewDecidedPayloadSchema.safeParse({
          ...PAYLOAD,
          [field]: "leaked",
        }).success,
      ).toBe(false);
    },
  );

  it("refuses a decision outside approved, rejected and withheld", () => {
    expect(
      hostNotificationA2aReviewDecidedPayloadSchema.safeParse({
        ...PAYLOAD,
        decision: "pending",
      }).success,
    ).toBe(false);
  });

  it("requires a surface of chat or terminal", () => {
    const { surface: _surface, ...withoutSurface } = PAYLOAD;
    expect(
      hostNotificationA2aReviewDecidedPayloadSchema.safeParse(withoutSurface)
        .success,
    ).toBe(false);
    expect(
      hostNotificationA2aReviewDecidedPayloadSchema.safeParse({
        ...PAYLOAD,
        surface: "browser",
      }).success,
    ).toBe(false);
    expect(
      hostNotificationA2aReviewDecidedPayloadSchema.safeParse({
        ...PAYLOAD,
        surface: "terminal",
      }).success,
    ).toBe(true);
  });

  it("is read only for its own notification kind", () => {
    expect(
      parseKnownHostNotificationPayloadForKind("a2a.review.decided", PAYLOAD),
    ).toEqual(PAYLOAD);
    expect(
      parseKnownHostNotificationPayloadForKind("collab.invited", PAYLOAD),
    ).toBeNull();
  });
});

describe("a2a.review.decided presentation", () => {
  it.each([
    ["approved", "Approved and released for delivery"],
    ["rejected", "Rejected and not released to the bot"],
    ["withheld", "Approved, but not released: access changed"],
  ] as const)("titles a %s decision", (decision, title) => {
    expect(
      formatHostNotificationPresentation(entryWith({ ...PAYLOAD, decision })),
    ).toMatchObject({
      title,
      body: "Your agent's message to a team's bot",
    });
  });

  it("falls back to a generic title when the payload does not parse", () => {
    const presentation = formatHostNotificationPresentation(
      entryWith({ kind: "a2a_review_decided", decision: "approved" }),
    );
    expect(presentation.title).toBe("Message reviewed");
    expect(presentation.body).toBe("Your agent's message to a team's bot");
  });

  it("never puts an id from the payload into the copy", () => {
    const { title, body } = formatHostNotificationPresentation(
      entryWith(PAYLOAD),
    );
    for (const id of [
      PAYLOAD.reviewId,
      PAYLOAD.epicId,
      PAYLOAD.chatId,
      PAYLOAD.hostId,
    ]) {
      expect(title).not.toContain(id);
      expect(body).not.toContain(id);
    }
  });
});
