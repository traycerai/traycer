import { describe, expect, it } from "vitest";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import {
  formatHostNotificationPresentation,
  hiddenHostNotificationKinds,
  hostNotificationCloudEntrySchemaV26,
  hostNotificationEntrySchemaV25,
  hostNotificationEntrySchemaV26,
  hostNotificationHooksRemovedPayloadSchema,
  hostNotificationsCloudFeedSubscribeServerFrameSchemaV15,
  hostNotificationsCloudFeedSubscribeServerFrameSchemaV16,
  hostNotificationsListDowngradeV25ToV10,
  hostNotificationsListResponseSchemaV10,
  hostNotificationsListResponseSchemaV24,
  hostNotificationsListResponseSchemaV25,
  hostNotificationsSubscribeServerFrameSchemaV16,
  hostNotificationsSubscribeServerFrameSchemaV17,
  notificationHooksRemovedMessage,
  visibleHostNotificationKinds,
  type HostNotificationsSurface,
} from "@traycer/protocol/host/notifications/contracts";

const REMOVED = "notification.hooks.removed";

const HTTP_HOOK = {
  id: "hook-2",
  name: "Webhook",
  enabled: true,
  severities: ["failure"],
  action: {
    type: "http",
    url: "https://hooks.example.com/a",
    headers: { "X-Tag": "t" },
  },
};

const ENTRY_BASE = {
  id: "receipt-1",
  updatedAt: 1_700_000_000_000,
  readAt: null,
  sourceRef: "hook-removal:receipt-1",
  epicId: null,
  chatId: null,
  severity: "info",
  outcome: "completed",
};

function removalEntry(
  payload: Record<string, unknown>,
): Record<string, unknown> {
  return { ...ENTRY_BASE, kind: REMOVED, payload };
}

const REMOVAL_PAYLOAD = {
  kind: "notification_hooks_removed",
  hostId: "host-1",
  hostName: "Work laptop",
  count: 2,
};

const SANDBOX_ENTRY = {
  ...ENTRY_BASE,
  id: "sandbox-1",
  kind: "sandbox.notice",
  payload: {
    kind: "sandbox_notice",
    sandboxId: "sbx-1",
    sandboxName: "box",
    notice: { kind: "resting_destroyed" },
  },
};

const LIST: HostNotificationsSurface = { method: "host.notifications.list" };
const FEED: HostNotificationsSurface = {
  method: "host.notifications.feed.subscribe",
};
const CLOUD: HostNotificationsSurface = {
  method: "host.notifications.cloudFeed.subscribe",
};

function feedUpsert(entry: Record<string, unknown>): Record<string, unknown> {
  return {
    kind: "upserted",
    hasBinaryPayload: false,
    entry,
    removedIds: [],
    summary: { unreadCount: 1, attentionCount: 0 },
  };
}

function cloudSnapshot(
  entry: Record<string, unknown>,
): Record<string, unknown> {
  return {
    kind: "snapshot",
    hasBinaryPayload: false,
    connectionState: "connected",
    version: 1,
    rows: [
      {
        entryId: "0195a1f0-0001-7000-8000-00000000000a",
        originHostId: "host-1",
        coalesceKey: "hook-removal:receipt-1",
        entry,
        presentation: { epicTitle: null, chatTitle: null },
      },
    ],
    summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
  };
}

describe("the removal notice on each negotiated version", () => {
  it("is carried by list @2.5, feed @1.7 and cloudFeed @1.6", () => {
    const entry = removalEntry(REMOVAL_PAYLOAD);

    expect(
      hostNotificationsListResponseSchemaV25.safeParse({
        entries: [entry],
        nextCursor: null,
      }).success,
    ).toBe(true);
    expect(
      hostNotificationsSubscribeServerFrameSchemaV17.safeParse(
        feedUpsert(entry),
      ).success,
    ).toBe(true);
    expect(
      hostNotificationsCloudFeedSubscribeServerFrameSchemaV16.safeParse(
        cloudSnapshot(entry),
      ).success,
    ).toBe(true);
  });

  it("is rejected by list @2.4, feed @1.6 and cloudFeed @1.5, whose peers cannot parse it", () => {
    const entry = removalEntry(REMOVAL_PAYLOAD);

    expect(
      hostNotificationsListResponseSchemaV24.safeParse({
        entries: [entry],
        nextCursor: null,
      }).success,
    ).toBe(false);
    expect(
      hostNotificationsSubscribeServerFrameSchemaV16.safeParse(
        feedUpsert(entry),
      ).success,
    ).toBe(false);
    expect(
      hostNotificationsCloudFeedSubscribeServerFrameSchemaV15.safeParse(
        cloudSnapshot(entry),
      ).success,
    ).toBe(false);
    expect(hostNotificationEntrySchemaV25.safeParse(entry).success).toBe(false);
  });

  it.each([
    ["list @2.4", LIST, { major: 2, minor: 4 }],
    ["feed @1.6", FEED, { major: 1, minor: 6 }],
    ["cloudFeed @1.5", CLOUD, { major: 1, minor: 5 }],
  ])("excludes it centrally at %s", (_label, surface, version) => {
    expect(visibleHostNotificationKinds(surface, version)).not.toContain(
      REMOVED,
    );
    expect(hiddenHostNotificationKinds(surface, version)).toContain(REMOVED);
  });

  it.each([
    ["list @2.5", LIST, { major: 2, minor: 5 }],
    ["feed @1.7", FEED, { major: 1, minor: 7 }],
    ["cloudFeed @1.6", CLOUD, { major: 1, minor: 6 }],
  ])(
    "carries it at %s but hides it from reads, as a retired kind",
    (_label, surface, version) => {
      expect(visibleHostNotificationKinds(surface, version)).toContain(REMOVED);
      expect(hiddenHostNotificationKinds(surface, version)).toContain(REMOVED);
    },
  );

  it("keeps sandbox notices on the cloud feed only", () => {
    const sandboxFrame = cloudSnapshot(SANDBOX_ENTRY);

    expect(
      visibleHostNotificationKinds(CLOUD, { major: 1, minor: 5 }),
    ).toContain("sandbox.notice");
    expect(
      visibleHostNotificationKinds(CLOUD, { major: 1, minor: 6 }),
    ).toContain("sandbox.notice");
    expect(
      visibleHostNotificationKinds(LIST, { major: 2, minor: 5 }),
    ).not.toContain("sandbox.notice");
    expect(
      hostNotificationsCloudFeedSubscribeServerFrameSchemaV16.safeParse(
        sandboxFrame,
      ).success,
    ).toBe(true);
    expect(
      hostNotificationsListResponseSchemaV25.safeParse({
        entries: [SANDBOX_ENTRY],
        nextCursor: null,
      }).success,
    ).toBe(false);
  });

  it("is dropped, not passed through, when a released v1 caller reads list @2.5", () => {
    const removal = hostNotificationEntrySchemaV26.parse(
      removalEntry(REMOVAL_PAYLOAD),
    );
    const agent = hostNotificationEntrySchemaV26.parse({
      ...ENTRY_BASE,
      id: "agent-1",
      kind: "agent.stopped",
      severity: "done",
      payload: { outcome: "completed" },
    });
    const result = hostNotificationsListDowngradeV25ToV10.downgradeResponse({
      entries: [removal, agent],
      nextCursor: null,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.entries.map((entry) => entry.id)).toEqual(["agent-1"]);
    expect(
      hostNotificationsListResponseSchemaV10.safeParse(result.value).success,
    ).toBe(true);
  });

  it("is registered from list 2.5, feed 1.7 and cloudFeed 1.6 on", () => {
    expect(
      hostRpcRegistry["host.notifications.list"][2].latestMinor,
    ).toBeGreaterThanOrEqual(5);
    expect(
      hostStreamRpcRegistry["host.notifications.feed.subscribe"][1].latestMinor,
    ).toBeGreaterThanOrEqual(7);
    expect(
      hostStreamRpcRegistry["host.notifications.cloudFeed.subscribe"][1]
        .latestMinor,
    ).toBeGreaterThanOrEqual(6);
  });
});

describe("removal notice payload and copy", () => {
  it("is exact: no hook configuration, URL or header can ride along", () => {
    expect(
      hostNotificationHooksRemovedPayloadSchema.safeParse(REMOVAL_PAYLOAD)
        .success,
    ).toBe(true);
    for (const extra of [
      { url: "https://hooks.example.com/a" },
      { headers: { Authorization: "Bearer x" } },
      { hooks: [HTTP_HOOK] },
      { hookIds: ["hook-2"] },
    ]) {
      expect(
        hostNotificationHooksRemovedPayloadSchema.safeParse({
          ...REMOVAL_PAYLOAD,
          ...extra,
        }).success,
      ).toBe(false);
    }
    expect(
      hostNotificationHooksRemovedPayloadSchema.safeParse({
        ...REMOVAL_PAYLOAD,
        count: 0,
      }).success,
    ).toBe(false);
  });

  it("states the plural sentence exactly", () => {
    expect(notificationHooksRemovedMessage("Work laptop", 2)).toBe(
      "Removed 2 notification hooks from Work laptop because they could send its private data.",
    );
  });

  it("states the singular sentence exactly", () => {
    expect(notificationHooksRemovedMessage("Work laptop", 1)).toBe(
      "Removed 1 notification hook from Work laptop because it could send its private data.",
    );
  });

  it("formats an entry with the same sentence and the notice title", () => {
    const entry = hostNotificationCloudEntrySchemaV26.parse(
      removalEntry(REMOVAL_PAYLOAD),
    );

    expect(formatHostNotificationPresentation(entry)).toEqual({
      title: "Notification hooks removed",
      body: "Removed 2 notification hooks from Work laptop because they could send its private data.",
    });
  });

  it("falls back to generic copy that echoes nothing from a payload it does not recognise", () => {
    const entry = hostNotificationCloudEntrySchemaV26.parse(
      removalEntry({
        ...REMOVAL_PAYLOAD,
        url: "https://hooks.example.com/secret-path",
      }),
    );
    const presentation = formatHostNotificationPresentation(entry);

    expect(presentation).toEqual({
      title: "Notification hooks removed",
      body: "Review notification hooks on the affected computer.",
    });
    expect(JSON.stringify(presentation)).not.toContain("secret-path");
  });
});
