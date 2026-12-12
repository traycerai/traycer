import { describe, expect, it } from "vitest";
import {
  buildNotificationActivationEnvelope,
  feedIdFromEnvelopeFeed,
  parseNotificationActivationPayload,
} from "@/lib/notifications/notification-activation-envelope";

describe("notification activation envelope", () => {
  it("round-trips a V1 envelope through build and parse", () => {
    const envelope = buildNotificationActivationEnvelope({
      route: { kind: "chat", epicId: "epic-1", chatId: "chat-1" },
      feed: { source: "host", id: "n-1" },
      chimeEventType: "needs_action",
      originHostId: "host-a",
      sender: null,
    });

    expect(envelope).toEqual({
      kind: "notificationActivation",
      version: 1,
      route: { kind: "chat", epicId: "epic-1", chatId: "chat-1" },
      feed: { source: "host", id: "n-1" },
      chimeEventType: "needs_action",
      originHostId: "host-a",
      sender: null,
    });
    expect(feedIdFromEnvelopeFeed(envelope.feed)).toBe("host:n-1");
    expect(parseNotificationActivationPayload(envelope)).toEqual({
      kind: "v1",
      envelope,
    });
  });

  it("round-trips a parked browser session's route", () => {
    // The route stored on the envelope is the NORMALIZED payload
    // (`browserSession`), not the raw host kind (`browser_human_needed`), and
    // `parseEnvelopeV1` re-parses it on the way back in. Without a parser arm
    // for the normalized shape the whole envelope is rejected and the click
    // degrades to opening the center instead of the tile.
    const envelope = buildNotificationActivationEnvelope({
      route: {
        kind: "browserSession",
        epicId: "epic-3",
        sessionId: "session-1",
        tabId: "tab-1",
        requestingChatId: undefined,
      },
      feed: { source: "host", id: "n-2" },
      chimeEventType: "needs_action",
      originHostId: "host-a",
      sender: null,
    });

    expect(parseNotificationActivationPayload(envelope)).toEqual({
      kind: "v1",
      envelope,
    });
  });

  it("accepts null originHostId for host-less rows", () => {
    const envelope = buildNotificationActivationEnvelope({
      route: { kind: "epic", epicId: "epic-2" },
      feed: { source: "app-local", id: "local-1" },
      chimeEventType: "failure",
      originHostId: null,
      sender: null,
    });

    expect(parseNotificationActivationPayload(envelope)).toEqual({
      kind: "v1",
      envelope,
    });
    expect(feedIdFromEnvelopeFeed(envelope.feed)).toBe("app-local:local-1");
  });

  it("carries a sender through build and parse", () => {
    const sender = {
      chatKind: "thread",
      hostId: "host-a",
      bot: { chatId: "bot-1", title: "Docs bot", appearance: null },
    } as const;
    const envelope = buildNotificationActivationEnvelope({
      route: { kind: "chat", epicId: "epic-1", chatId: "chat-1" },
      feed: { source: "host", id: "n-1" },
      chimeEventType: "needs_action",
      originHostId: "host-a",
      sender,
    });

    expect(envelope.sender).toEqual(sender);
    expect(parseNotificationActivationPayload(envelope)).toEqual({
      kind: "v1",
      envelope,
    });
  });

  it("reads an envelope from a build before senders as having none", () => {
    const parsed = parseNotificationActivationPayload({
      kind: "notificationActivation",
      version: 1,
      route: { kind: "epic", epicId: "epic-2" },
      feed: { source: "host", id: "n-1" },
      chimeEventType: "done",
      originHostId: null,
    });

    expect(parsed).toMatchObject({ kind: "v1", envelope: { sender: null } });
  });

  it("reads a malformed sender as none and still parses the envelope", () => {
    const parsed = parseNotificationActivationPayload({
      kind: "notificationActivation",
      version: 1,
      route: { kind: "epic", epicId: "epic-2" },
      feed: { source: "host", id: "n-1" },
      chimeEventType: "done",
      originHostId: null,
      sender: { chatKind: "channel", bot: null },
    });

    expect(parsed).toMatchObject({ kind: "v1", envelope: { sender: null } });
  });

  it("migrates the former collaboration chime lane in an in-flight envelope", () => {
    const legacyEnvelope = {
      kind: "notificationActivation",
      version: 1,
      route: { kind: "epic", epicId: "epic-2" },
      feed: { source: "global", id: "global-1" },
      chimeEventType: "collaboration",
      originHostId: null,
    };

    expect(parseNotificationActivationPayload(legacyEnvelope)).toEqual({
      kind: "v1",
      envelope: { ...legacyEnvelope, chimeEventType: "info", sender: null },
    });
  });

  it("keys a cloud feed identity by notification id alone, independent of origin host", () => {
    const envelope = buildNotificationActivationEnvelope({
      route: { kind: "chat", epicId: "epic-1", chatId: "chat-1" },
      feed: { source: "cloud", id: "notification/1" },
      chimeEventType: "done",
      originHostId: "host/a",
      sender: null,
    });

    expect(feedIdFromEnvelopeFeed(envelope.feed)).toBe(
      "cloud:notification%2F1",
    );
    expect(envelope.originHostId).toBe("host/a");
    expect(parseNotificationActivationPayload(envelope)).toEqual({
      kind: "v1",
      envelope,
    });
  });

  it("falls back to a legacy raw route payload", () => {
    const payload = {
      kind: "artifact",
      epicId: "epic-3",
      artifactId: "art-1",
      threadId: "thread-1",
    };

    expect(parseNotificationActivationPayload(payload)).toEqual({
      kind: "legacy",
      payload: {
        kind: "artifact",
        epicId: "epic-3",
        artifactId: "art-1",
        threadId: "thread-1",
      },
    });
  });

  it("reports unknown for non-objects and unrecognized shapes", () => {
    expect(parseNotificationActivationPayload(null)).toEqual({
      kind: "unknown",
    });
    expect(parseNotificationActivationPayload("chat")).toEqual({
      kind: "unknown",
    });
    expect(
      parseNotificationActivationPayload({ kind: "not-a-payload" }),
    ).toEqual({
      kind: "unknown",
    });
  });

  it("rejects malformed V1 envelopes and does not fall through to legacy", () => {
    const base = {
      kind: "notificationActivation",
      version: 1,
      route: { kind: "epic", epicId: "epic-1" },
      feed: { source: "host", id: "n-1" },
      originHostId: "host-a",
    };

    expect(parseNotificationActivationPayload({ ...base, version: 2 })).toEqual(
      { kind: "unknown" },
    );
    expect(
      parseNotificationActivationPayload({ ...base, kind: "other" }),
    ).toEqual({ kind: "unknown" });
    expect(
      parseNotificationActivationPayload({ ...base, feed: undefined }),
    ).toEqual({ kind: "unknown" });
    expect(
      parseNotificationActivationPayload({
        ...base,
        feed: { source: "host", id: "" },
      }),
    ).toEqual({ kind: "unknown" });
    expect(
      parseNotificationActivationPayload({
        ...base,
        feed: { source: "device", id: "n-1" },
      }),
    ).toEqual({ kind: "unknown" });
    expect(
      parseNotificationActivationPayload({
        ...base,
        originHostId: 42,
      }),
    ).toEqual({ kind: "unknown" });
    expect(
      parseNotificationActivationPayload({
        ...base,
        route: { kind: "epic" },
      }),
    ).toEqual({ kind: "unknown" });
  });

  it("builds feed ids that match merged-notification feed prefixes", () => {
    expect(feedIdFromEnvelopeFeed({ source: "host", id: "abc" })).toBe(
      "host:abc",
    );
    expect(feedIdFromEnvelopeFeed({ source: "global", id: "g-1" })).toBe(
      "global:g-1",
    );
    expect(feedIdFromEnvelopeFeed({ source: "app-local", id: "a:1" })).toBe(
      "app-local:a:1",
    );
  });
});
