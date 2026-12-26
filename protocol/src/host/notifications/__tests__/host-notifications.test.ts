import { describe, expect, it } from "vitest";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import {
  HOST_NOTIFICATIONS_INDICATOR_BATCH_CAP,
  hostNotificationsClearAll,
  hostNotificationEntrySchema,
  hostNotificationsIndicatorState,
  hostNotificationsIndicatorStateUpgradeV10ToV11,
  hostNotificationsIndicatorStateV10,
  hostNotificationsIndicatorStateV11,
  hostNotificationsIndicatorStateV12,
  hostNotificationsIndicatorStateV13,
  hostNotificationsIndicatorStateV14,
  hostNotificationsIndicatorStateRequestSchemaV14,
  hostNotificationsIndicatorStateResponseSchema,
  hostNotificationsListV10,
  hostNotificationsListV20,
  hostNotificationsListRequestSchema,
  hostNotificationsListRequestSchemaV10,
  hostNotificationsListResponseSchema,
  hostNotificationsListResponseSchemaV10,
  hostNotificationsListUpgradeV10ToV20,
  hostNotificationsListDowngradeV24ToV10,
  hostNotificationsListDowngradeV27ToV10,
  hostNotificationsMarkAllRead,
  hostNotificationsMarkRead,
  hostNotificationsSubscribeV10,
  hostNotificationsFeedSubscribeV10,
  hostNotificationsCloudFeedSubscribeV10,
  hostNotificationsCloudFeedRowSchema,
  hostNotificationCloudEntrySchemaV210,
  hostNotificationCloudEntrySchemaV211,
  hostNotificationsCloudFeedSubscribeServerFrameSchemaV110,
  hostNotificationsCloudFeedSubscribeServerFrameSchemaV111,
  hostNotificationsCloudFeedSubscribeServerFrameSchemaV10,
  hostNotificationsCloudFeedEntryRequestSchema,
  hostNotificationsCloudFeedClearAllRequestSchema,
  hostNotificationsCloudFeedMutationResponseSchema,
  hostNotificationsCloudFeedMarkAllReadResponseSchema,
  hostNotificationsCloudFeedMarkRead,
  hostNotificationsCloudFeedMarkAllRead,
  hostNotificationsCloudFeedResolve,
  hostNotificationsCloudFeedClear,
  hostNotificationsCloudFeedClearAll,
  hostNotificationsSubscribeClientFrameSchema,
  hostNotificationsSubscribeClientFrameSchemaV15,
  hostNotificationsSubscribeClientFrameSchemaV19,
  hostNotificationsSubscribeServerFrameSchema,
  hostNotificationsCopyDeltaFrameSchemaV19,
  hostNotificationsSubscribeServerFrameSchemaV10,
  hostNotificationsSubscribeOpenRequestSchema,
  hostNotificationsSubscribeOpenRequestSchemaV10,
  hostNotificationsSummarySchema,
  hostNotificationEntrySchemaV21,
  hostNotificationEntrySchemaV22,
  hiddenHostNotificationKinds,
  formatHostNotificationPresentation,
  visibleHostNotificationKinds,
  ALL_HOST_NOTIFICATION_KINDS,
  RELEASED_HOST_NOTIFICATION_KINDS,
  type HostNotificationsSurface,
} from "@traycer/protocol/host/notifications/contracts";
import {
  buildStreamManifest,
  checkStreamMethodCompatibility,
} from "@traycer/protocol/framework/stream-compat";
import { SERVES_EVERY_INSTALLED_MAJOR } from "@traycer/protocol/framework/capability-manifest";

const APPROVAL_ENTRY = {
  id: "notification-1",
  updatedAt: 1_700_000_000_000,
  readAt: null,
  resolvedAt: null,
  epicId: "epic-1",
  chatId: "chat-1",
  kind: "approval.requested" as const,
  sourceRef: "approval-1",
  severity: "needs_action" as const,
  outcome: null,
  payload: {
    epicId: "epic-1",
    chatId: "chat-1",
    approvalId: "approval-1",
  },
};

const STOPPED_ENTRY = {
  id: "notification-2",
  updatedAt: 1_700_000_000_010,
  readAt: null,
  epicId: "epic-1",
  chatId: "chat-1",
  kind: "agent.stopped" as const,
  sourceRef: "agent-1",
  severity: "failure" as const,
  outcome: "errored" as const,
  payload: {
    epicId: "epic-1",
    chatId: "chat-1",
    agentId: "agent-1",
    outcome: "errored" as const,
    code: "rate_limit",
    message: "rate limit reached",
  },
};

const WORKSPACE_OPERATION_FAILED_ENTRY = {
  ...STOPPED_ENTRY,
  id: "notification-3",
  kind: "workspace.operation.failed" as const,
  sourceRef: "setup-event-1",
  payload: {
    kind: "workspace_operation_failed",
    epicId: "epic-1",
    chatId: "chat-1",
    chatTitle: "Deploy checkout fix",
    taskTitle: "Checkout notifications",
    operation: "setup",
    title: "Workspace setup failed",
    message: "Setup exited with code 1.",
    outcome: "errored" as const,
  },
};

const SUMMARY = { unreadCount: 2, attentionCount: 1 } as const;

const ATTENTION_CURSOR = {
  kind: "attention" as const,
  tier: "blocking" as const,
  updatedAt: 1_700_000_000_000,
  id: "notification-1",
};

const CHRONOLOGICAL_CURSOR = {
  kind: "chronological" as const,
  updatedAt: 1_700_000_000_010,
  id: "notification-2",
};

describe("flat host notification entry schema", () => {
  it("parses complete needs-action and failure entries", () => {
    expect(hostNotificationEntrySchema.parse(APPROVAL_ENTRY)).toEqual(
      APPROVAL_ENTRY,
    );
    expect(hostNotificationEntrySchema.parse(STOPPED_ENTRY)).toEqual(
      STOPPED_ENTRY,
    );
    expect(
      hostNotificationEntrySchema.parse(WORKSPACE_OPERATION_FAILED_ENTRY),
    ).toEqual(WORKSPACE_OPERATION_FAILED_ENTRY);
  });

  it("requires unresolved-state metadata on needs-action rows", () => {
    const { resolvedAt: _resolvedAt, ...entryWithoutResolvedAt } =
      APPROVAL_ENTRY;
    expect(() =>
      hostNotificationEntrySchema.parse(entryWithoutResolvedAt),
    ).toThrow();
  });

  it("keeps agent.stalled aligned with the persisted errored outcome", () => {
    expect(
      hostNotificationEntrySchema.parse({
        ...STOPPED_ENTRY,
        id: "notification-3",
        kind: "agent.stalled",
        outcome: "errored",
        payload: { agentId: "agent-1", reason: "provider_throttle" },
      }).outcome,
    ).toBe("errored");
    expect(() =>
      hostNotificationEntrySchema.parse({
        ...STOPPED_ENTRY,
        id: "notification-3",
        kind: "agent.stalled",
        outcome: null,
        payload: { agentId: "agent-1", reason: "provider_throttle" },
      }),
    ).toThrow();
  });

  it("keeps workspace failures aligned with the persisted errored outcome", () => {
    expect(
      hostNotificationEntrySchema.parse(WORKSPACE_OPERATION_FAILED_ENTRY)
        .outcome,
    ).toBe("errored");
    expect(() =>
      hostNotificationEntrySchema.parse({
        ...WORKSPACE_OPERATION_FAILED_ENTRY,
        outcome: null,
      }),
    ).toThrow();
  });
});

describe("host.notifications.list@1.0 frozen all/unread surface", () => {
  it("parses the complete entry surface on the flat V10 response", () => {
    expect(
      hostNotificationsListResponseSchemaV10.parse({
        entries: [APPROVAL_ENTRY, STOPPED_ENTRY],
        nextCursor: null,
      }),
    ).toEqual({ entries: [APPROVAL_ENTRY, STOPPED_ENTRY], nextCursor: null });
  });

  it("accepts all/unread filters with flat keyset cursors", () => {
    expect(
      hostNotificationsListRequestSchemaV10.parse({
        filter: "all",
        limit: 25,
        cursor: { updatedAt: 1_700_000_000_000, id: "notification-1" },
      }),
    ).toEqual({
      filter: "all",
      limit: 25,
      cursor: { updatedAt: 1_700_000_000_000, id: "notification-1" },
    });
    expect(
      hostNotificationsListRequestSchemaV10.parse({
        filter: "unread",
        limit: 10,
      }),
    ).toEqual({ filter: "unread", limit: 10 });
  });

  it("rejects native V20 filters on the frozen V10 request", () => {
    expect(
      hostNotificationsListRequestSchemaV10.safeParse({
        filter: "attention",
        limit: 25,
      }).success,
    ).toBe(false);
    expect(
      hostNotificationsListRequestSchemaV10.safeParse({
        filter: "recent",
        limit: 25,
      }).success,
    ).toBe(false);
  });
});

describe("host.notifications.list@2.0 native projections", () => {
  it("parses the complete entry surface on the native response", () => {
    expect(
      hostNotificationsListResponseSchema.parse({
        entries: [APPROVAL_ENTRY, STOPPED_ENTRY],
        nextCursor: null,
      }),
    ).toEqual({ entries: [APPROVAL_ENTRY, STOPPED_ENTRY], nextCursor: null });
  });

  it("accepts matching filter/cursor pairings", () => {
    expect(
      hostNotificationsListRequestSchema.parse({
        filter: "attention",
        limit: 25,
        cursor: ATTENTION_CURSOR,
      }),
    ).toEqual({
      filter: "attention",
      limit: 25,
      cursor: ATTENTION_CURSOR,
    });
    expect(
      hostNotificationsListRequestSchema.parse({
        filter: "recent",
        limit: 25,
        cursor: CHRONOLOGICAL_CURSOR,
      }),
    ).toEqual({
      filter: "recent",
      limit: 25,
      cursor: CHRONOLOGICAL_CURSOR,
    });
    expect(
      hostNotificationsListRequestSchema.parse({
        filter: "unreadRecent",
        limit: 25,
        cursor: CHRONOLOGICAL_CURSOR,
      }),
    ).toEqual({
      filter: "unreadRecent",
      limit: 25,
      cursor: CHRONOLOGICAL_CURSOR,
    });
  });

  it("rejects mismatched filter/cursor pairs and legacy filters", () => {
    expect(
      hostNotificationsListRequestSchema.safeParse({
        filter: "attention",
        limit: 25,
        cursor: CHRONOLOGICAL_CURSOR,
      }).success,
    ).toBe(false);
    expect(
      hostNotificationsListRequestSchema.safeParse({
        filter: "recent",
        limit: 25,
        cursor: ATTENTION_CURSOR,
      }).success,
    ).toBe(false);
    expect(
      hostNotificationsListRequestSchema.safeParse({
        filter: "all",
        limit: 25,
      }).success,
    ).toBe(false);
    expect(
      hostNotificationsListRequestSchema.safeParse({
        filter: "unread",
        limit: 25,
      }).success,
    ).toBe(false);
  });
});

describe("host.notifications.list V10↔V20 upgrade/downgrade bridges", () => {
  it("upgrades all/unread requests onto recent/unreadRecent with chronological cursors", () => {
    expect(
      hostNotificationsListUpgradeV10ToV20.upgradeRequest({
        filter: "all",
        limit: 25,
        cursor: { updatedAt: 1_700_000_000_000, id: "notification-1" },
      }),
    ).toEqual({
      filter: "recent",
      limit: 25,
      cursor: {
        kind: "chronological",
        updatedAt: 1_700_000_000_000,
        id: "notification-1",
      },
    });
    expect(
      hostNotificationsListUpgradeV10ToV20.upgradeRequest({
        filter: "unread",
        limit: 10,
      }),
    ).toEqual({ filter: "unreadRecent", limit: 10 });
  });

  it("upgrades flat response cursors onto chronological cursors", () => {
    expect(
      hostNotificationsListUpgradeV10ToV20.upgradeResponse({
        entries: [STOPPED_ENTRY],
        nextCursor: { updatedAt: 1_700_000_000_010, id: "notification-2" },
      }),
    ).toEqual({
      entries: [STOPPED_ENTRY],
      nextCursor: {
        kind: "chronological",
        updatedAt: 1_700_000_000_010,
        id: "notification-2",
      },
    });
    expect(
      hostNotificationsListUpgradeV10ToV20.upgradeResponse({
        entries: [],
        nextCursor: null,
      }),
    ).toEqual({ entries: [], nextCursor: null });
  });

  it("downgrades recent/unreadRecent onto all/unread and strips cursor kind", () => {
    expect(
      hostNotificationsListDowngradeV24ToV10.downgradeRequest({
        filter: "recent",
        limit: 25,
        cursor: CHRONOLOGICAL_CURSOR,
      }),
    ).toEqual({
      ok: true,
      value: {
        filter: "all",
        limit: 25,
        cursor: {
          updatedAt: CHRONOLOGICAL_CURSOR.updatedAt,
          id: CHRONOLOGICAL_CURSOR.id,
        },
      },
    });
    expect(
      hostNotificationsListDowngradeV24ToV10.downgradeRequest({
        filter: "unreadRecent",
        limit: 10,
      }),
    ).toEqual({
      ok: true,
      value: { filter: "unread", limit: 10 },
    });
  });

  it("downgrades response cursors by stripping kind", () => {
    expect(
      hostNotificationsListDowngradeV24ToV10.downgradeResponse({
        entries: [STOPPED_ENTRY],
        nextCursor: CHRONOLOGICAL_CURSOR,
      }),
    ).toEqual({
      ok: true,
      value: {
        entries: [STOPPED_ENTRY],
        nextCursor: {
          updatedAt: CHRONOLOGICAL_CURSOR.updatedAt,
          id: CHRONOLOGICAL_CURSOR.id,
        },
      },
    });
  });

  it("rejects attention downgrade with a structured unsupported error", () => {
    expect(
      hostNotificationsListDowngradeV24ToV10.downgradeRequest({
        filter: "attention",
        limit: 25,
        cursor: ATTENTION_CURSOR,
      }),
    ).toEqual({
      ok: false,
      error: {
        code: "DOWNGRADE_UNSUPPORTED",
        message:
          "The attention projection has no representation in host.notifications.list@1.0",
      },
    });
  });
});

describe("host.notifications.summary", () => {
  it("accepts nonnegative counts and rejects negatives", () => {
    expect(hostNotificationsSummarySchema.parse(SUMMARY)).toEqual(SUMMARY);
    expect(
      hostNotificationsSummarySchema.safeParse({
        unreadCount: -1,
        attentionCount: 0,
      }).success,
    ).toBe(false);
  });
});

describe("host.notifications.markRead@1.0", () => {
  it("uses an explicit ids/entity discriminant", () => {
    expect(
      hostNotificationsMarkRead.requestSchema.parse({
        kind: "ids",
        ids: ["notification-1"],
      }),
    ).toEqual({ kind: "ids", ids: ["notification-1"] });
    expect(
      hostNotificationsMarkRead.requestSchema.parse({
        kind: "entity",
        entity: { epicId: "epic-1", chatId: "chat-1" },
      }),
    ).toEqual({
      kind: "entity",
      entity: { epicId: "epic-1", chatId: "chat-1" },
    });
  });
});

describe("host.notifications.clearAll@1.0", () => {
  it("uses a timestamp boundary so newer notifications survive", () => {
    expect(
      hostNotificationsClearAll.requestSchema.parse({
        beforeUpdatedAt: 1_700_000_000_000,
      }),
    ).toEqual({ beforeUpdatedAt: 1_700_000_000_000 });
  });
});

describe("host.notifications.indicatorState", () => {
  it("accepts bounded separate epic and chat batches", () => {
    expect(
      hostNotificationsIndicatorState.requestSchema.parse({
        epicIds: ["epic-1"],
        chatIds: ["chat-1"],
      }),
    ).toEqual({ epicIds: ["epic-1"], chatIds: ["chat-1"] });
    expect(
      hostNotificationsIndicatorState.requestSchema.safeParse({
        epicIds: Array.from(
          { length: HOST_NOTIFICATIONS_INDICATOR_BATCH_CAP + 1 },
          (_, i) => `epic-${i}`,
        ),
        chatIds: [],
      }).success,
    ).toBe(false);
  });

  it("rejects the unreleased pendingPrompt response shape", () => {
    expect(
      hostNotificationsIndicatorState.responseSchema.safeParse({
        epics: {
          "epic-1": {
            pendingPrompt: true,
            unreadFailure: false,
            unreadDone: false,
          },
        },
        chats: {},
        complete: true,
      }).success,
    ).toBe(false);
  });

  it("adds an all-false pendingFork flag when bridging an older host", () => {
    expect(
      hostNotificationsIndicatorStateUpgradeV10ToV11.upgradeResponse({
        epics: {
          "epic-1": {
            pendingApproval: false,
            pendingInterview: true,
            unreadFailure: false,
            unreadDone: false,
          },
        },
        chats: {
          "chat-1": {
            pendingApproval: false,
            pendingInterview: false,
            unreadFailure: true,
            unreadDone: false,
          },
        },
      }),
    ).toEqual({
      epics: {
        "epic-1": {
          pendingApproval: false,
          pendingInterview: true,
          pendingFork: false,
          unreadFailure: false,
          unreadDone: false,
        },
      },
      chats: {
        "chat-1": {
          pendingApproval: false,
          pendingInterview: false,
          pendingFork: false,
          unreadFailure: true,
          unreadDone: false,
        },
      },
    });
  });

  const counted = {
    pendingApproval: false,
    pendingInterview: false,
    pendingFork: false,
    unreadFailure: false,
    unreadDone: true,
    unreadCount: 2,
  } as const;

  it("carries each entity's unread count and the answer's completeness at @1.2, and an @1.1 peer's parse drops both", () => {
    const line = hostRpcRegistry["host.notifications.indicatorState"][1];
    const response = {
      epics: { "epic-1": counted },
      chats: {},
      complete: true,
    };

    expect(line.versions[2].contract.responseSchema.parse(response)).toEqual(
      response,
    );
    expect(line.versions[1].contract.responseSchema.parse(response)).toEqual({
      epics: {
        "epic-1": {
          pendingApproval: false,
          pendingInterview: false,
          pendingFork: false,
          unreadFailure: false,
          unreadDone: true,
        },
      },
      chats: {},
    });
  });

  it("refuses an @1.2 entity without its count, and bridges an @1.1 host's answer to an unknown count rather than zero", () => {
    const line = hostRpcRegistry["host.notifications.indicatorState"][1];
    const { unreadCount: _dropped, ...uncounted } = counted;

    expect(
      line.versions[2].contract.responseSchema.safeParse({
        epics: { "epic-1": uncounted },
        chats: {},
        complete: true,
      }).success,
    ).toBe(false);
    expect(
      line.versions[2].upgradeFromPreviousVersion.upgradeResponse({
        epics: { "epic-1": uncounted },
        chats: { "chat-1": uncounted },
      }),
    ).toEqual({
      epics: { "epic-1": { ...uncounted, unreadCount: null } },
      chats: { "chat-1": { ...uncounted, unreadCount: null } },
      complete: null,
    });
  });

  it("refuses an @1.2 answer that does not say whether it is complete, and takes a partition that says it is not", () => {
    const line = hostRpcRegistry["host.notifications.indicatorState"][1];

    expect(
      line.versions[2].contract.responseSchema.safeParse({
        epics: { "epic-1": counted },
        chats: {},
      }).success,
    ).toBe(false);
    expect(
      line.versions[2].contract.responseSchema.parse({
        epics: {},
        chats: {},
        complete: false,
      }),
    ).toEqual({ epics: {}, chats: {}, complete: false });
  });

  it("bridges an @1.2 host's answer to an unknown worth-reading flag, keeping every other field", () => {
    const line = hostRpcRegistry["host.notifications.indicatorState"][1];

    expect(
      line.versions[3].upgradeFromPreviousVersion.upgradeResponse({
        epics: { "epic-1": counted },
        chats: { "chat-1": counted },
        complete: true,
      }),
    ).toEqual({
      epics: { "epic-1": { ...counted, unreadWorthReading: null } },
      chats: { "chat-1": { ...counted, unreadWorthReading: null } },
      complete: true,
    });
  });

  it("lets an @1.2 peer read an @1.3 answer, dropping only the worth-reading flag", () => {
    const line = hostRpcRegistry["host.notifications.indicatorState"][1];

    expect(
      line.versions[2].contract.responseSchema.parse({
        epics: { "epic-1": { ...counted, unreadWorthReading: true } },
        chats: { "chat-1": { ...counted, unreadWorthReading: false } },
        complete: true,
      }),
    ).toEqual({
      epics: { "epic-1": counted },
      chats: { "chat-1": counted },
      complete: true,
    });
  });
});

describe("host.notifications.subscribe@1.0 frozen legacy stream", () => {
  it("parses the released open request and rejects dual-limit feed shape", () => {
    expect(
      hostNotificationsSubscribeOpenRequestSchemaV10.parse({
        filter: "all",
        initialLimit: 50,
      }),
    ).toEqual({ filter: "all", initialLimit: 50 });
    expect(
      hostNotificationsSubscribeOpenRequestSchemaV10.parse({
        filter: "unread",
        initialLimit: 10,
      }),
    ).toEqual({ filter: "unread", initialLimit: 10 });
    expect(
      hostNotificationsSubscribeOpenRequestSchemaV10.safeParse({
        initialAttentionLimit: 50,
        initialRecentLimit: 50,
      }).success,
    ).toBe(false);
  });

  it("round-trips the flat released snapshot and lifecycle frames", () => {
    expect(
      hostNotificationsSubscribeServerFrameSchemaV10.parse({
        kind: "snapshot",
        hasBinaryPayload: false,
        entries: [APPROVAL_ENTRY, STOPPED_ENTRY],
      }),
    ).toMatchObject({
      kind: "snapshot",
      entries: [APPROVAL_ENTRY, STOPPED_ENTRY],
    });
    expect(
      hostNotificationsSubscribeServerFrameSchemaV10.parse({
        kind: "upserted",
        hasBinaryPayload: false,
        entry: STOPPED_ENTRY,
      }),
    ).toMatchObject({ kind: "upserted", entry: STOPPED_ENTRY });
    expect(
      hostNotificationsSubscribeServerFrameSchemaV10.parse({
        kind: "readStateChanged",
        hasBinaryPayload: false,
        ids: ["notification-1"],
        entityRefs: [{ epicId: "epic-1", chatId: "chat-1" }],
        readAt: 1_700_000_000_001,
        resolvedAt: null,
      }).kind,
    ).toBe("readStateChanged");
    expect(
      hostNotificationsSubscribeServerFrameSchemaV10.parse({
        kind: "cleared",
        hasBinaryPayload: false,
        beforeUpdatedAt: 1_700_000_000_000,
      }).kind,
    ).toBe("cleared");
  });

  it("rejects successor partitioned/snapshot and removal-only frames on the frozen schema", () => {
    expect(
      hostNotificationsSubscribeServerFrameSchemaV10.safeParse({
        kind: "snapshot",
        hasBinaryPayload: false,
        attention: { entries: [], nextCursor: null },
        recent: { entries: [], nextCursor: null },
        summary: SUMMARY,
      }).success,
    ).toBe(false);
    expect(
      hostNotificationsSubscribeServerFrameSchemaV10.safeParse({
        kind: "removed",
        hasBinaryPayload: false,
        removedIds: ["pruned-only"],
        summary: SUMMARY,
      }).success,
    ).toBe(false);
    // Zod object schemas strip unknown keys by default. Successor-only
    // fields on an otherwise-valid flat upserted frame must not survive
    // the frozen schema - the released shape is entry-only.
    const strippedUpsert = hostNotificationsSubscribeServerFrameSchemaV10.parse(
      {
        kind: "upserted",
        hasBinaryPayload: false,
        entry: STOPPED_ENTRY,
        removedIds: [],
        summary: SUMMARY,
      },
    );
    expect(strippedUpsert).toEqual({
      kind: "upserted",
      hasBinaryPayload: false,
      entry: STOPPED_ENTRY,
    });
    expect(strippedUpsert).not.toHaveProperty("removedIds");
    expect(strippedUpsert).not.toHaveProperty("summary");
  });
});

describe("host.notifications.feed.subscribe@1.0 successor stream", () => {
  it("parses dual initial limits and rejects the legacy open request", () => {
    expect(
      hostNotificationsSubscribeOpenRequestSchema.parse({
        initialAttentionLimit: 50,
        initialRecentLimit: 50,
      }),
    ).toEqual({ initialAttentionLimit: 50, initialRecentLimit: 50 });
    expect(
      hostNotificationsSubscribeOpenRequestSchema.safeParse({
        filter: "all",
        initialLimit: 50,
      }).success,
    ).toBe(false);
  });

  it("round-trips the atomic snapshot shape", () => {
    const snapshot = hostNotificationsSubscribeServerFrameSchema.parse({
      kind: "snapshot",
      hasBinaryPayload: false,
      attention: {
        entries: [APPROVAL_ENTRY],
        nextCursor: ATTENTION_CURSOR,
      },
      recent: {
        entries: [STOPPED_ENTRY],
        nextCursor: CHRONOLOGICAL_CURSOR,
      },
      summary: SUMMARY,
    });
    expect(snapshot.kind).toBe("snapshot");
    if (snapshot.kind !== "snapshot") {
      throw new Error("expected snapshot frame");
    }
    expect(snapshot.attention.entries).toEqual([APPROVAL_ENTRY]);
    expect(snapshot.recent.entries).toEqual([STOPPED_ENTRY]);
    expect(snapshot.summary).toEqual(SUMMARY);
  });

  it("round-trips each lifecycle frame with removedIds and summary", () => {
    expect(
      hostNotificationsSubscribeServerFrameSchema.parse({
        kind: "upserted",
        hasBinaryPayload: false,
        entry: STOPPED_ENTRY,
        removedIds: ["pruned-1"],
        summary: SUMMARY,
      }),
    ).toMatchObject({
      kind: "upserted",
      removedIds: ["pruned-1"],
      summary: SUMMARY,
    });

    expect(
      hostNotificationsSubscribeServerFrameSchema.parse({
        kind: "readStateChanged",
        hasBinaryPayload: false,
        ids: ["notification-1"],
        entityRefs: [{ epicId: "epic-1", chatId: "chat-1" }],
        readAt: 1_700_000_000_001,
        resolvedAt: 1_700_000_000_001,
        removedIds: [],
        summary: SUMMARY,
      }).kind,
    ).toBe("readStateChanged");

    expect(
      hostNotificationsSubscribeServerFrameSchema.parse({
        kind: "removed",
        hasBinaryPayload: false,
        removedIds: ["pruned-only"],
        summary: { unreadCount: 0, attentionCount: 0 },
      }),
    ).toMatchObject({
      kind: "removed",
      removedIds: ["pruned-only"],
    });

    expect(
      hostNotificationsSubscribeServerFrameSchema.parse({
        kind: "cleared",
        hasBinaryPayload: false,
        beforeUpdatedAt: 1_700_000_000_000,
        removedIds: ["notification-1"],
        summary: { unreadCount: 0, attentionCount: 0 },
      }).kind,
    ).toBe("cleared");
  });

  it("rejects duplicate removedIds and malformed lifecycle frames", () => {
    expect(
      hostNotificationsSubscribeServerFrameSchema.safeParse({
        kind: "upserted",
        hasBinaryPayload: false,
        entry: STOPPED_ENTRY,
        removedIds: ["dup", "dup"],
        summary: SUMMARY,
      }).success,
    ).toBe(false);
    expect(
      hostNotificationsSubscribeServerFrameSchema.safeParse({
        kind: "removed",
        hasBinaryPayload: false,
        removedIds: [],
        summary: SUMMARY,
      }).success,
    ).toBe(false);
    expect(
      hostNotificationsSubscribeServerFrameSchema.safeParse({
        kind: "snapshot",
        hasBinaryPayload: false,
        entries: [APPROVAL_ENTRY],
      }).success,
    ).toBe(false);
    expect(
      hostNotificationsSubscribeServerFrameSchema.safeParse({
        kind: "upserted",
        hasBinaryPayload: false,
        entry: STOPPED_ENTRY,
      }).success,
    ).toBe(false);
  });

  it("parses emission, presence, and pong frames", () => {
    expect(
      hostNotificationsSubscribeServerFrameSchema.parse({
        kind: "channelEmission",
        hasBinaryPayload: false,
        emissionId: "emission-1",
        channelId: "renderer",
        severity: "failure",
        rows: [STOPPED_ENTRY],
        reason: "new",
      }).kind,
    ).toBe("channelEmission");
    expect(
      hostNotificationsSubscribeClientFrameSchema.parse({
        kind: "presence",
        hasBinaryPayload: false,
        windowId: "window-1",
        focused: true,
        entity: { epicId: "epic-1", chatId: "chat-1" },
        at: 1_700_000_000_030,
      }).kind,
    ).toBe("presence");
    expect(
      hostNotificationsSubscribeServerFrameSchema.parse({
        kind: "pong",
        hasBinaryPayload: false,
      }).kind,
    ).toBe("pong");
  });
});

describe("host.notifications.feed.subscribe@1.9 copy delta", () => {
  const clientFrame = {
    kind: "cloudLanePresence",
    hasBinaryPayload: false,
    serving: true,
    copyVersion: null,
  } as const;
  const copyDelta = {
    kind: "copyDelta",
    hasBinaryPayload: false,
    rows: [APPROVAL_ENTRY],
    patches: [{ entryId: "copy-entry-1", readAt: null, resolvedAt: null }],
    hiddenIds: ["copy-entry-hidden"],
    copyVersion: 1,
  } as const;

  it("accepts a null or integer copyVersion on the V19 client frame", () => {
    expect(
      hostNotificationsSubscribeClientFrameSchemaV19.safeParse(clientFrame)
        .success,
    ).toBe(true);
    expect(
      hostNotificationsSubscribeClientFrameSchemaV19.safeParse({
        ...clientFrame,
        copyVersion: 2,
      }).success,
    ).toBe(true);
  });

  it("requires a nonnegative safe integer copyVersion on the V19 client frame", () => {
    for (const copyVersion of [
      undefined,
      -1,
      1.5,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      const frame = { ...clientFrame, copyVersion };
      expect(
        hostNotificationsSubscribeClientFrameSchemaV19.safeParse(frame).success,
      ).toBe(false);
    }
  });

  it("keeps the V15 client frame shape accepted", () => {
    const { copyVersion: _copyVersion, ...v15Frame } = clientFrame;
    expect(
      hostNotificationsSubscribeClientFrameSchemaV15.safeParse(v15Frame)
        .success,
    ).toBe(true);
  });

  it("accepts empty rows, patches, and hiddenIds", () => {
    expect(
      hostNotificationsCopyDeltaFrameSchemaV19.safeParse({
        ...copyDelta,
        rows: [],
        patches: [],
        hiddenIds: [],
      }).success,
    ).toBe(true);
  });

  it("requires patches and integer nonnegative patch markers", () => {
    const { patches: _patches, ...withoutPatches } = copyDelta;
    expect(
      hostNotificationsCopyDeltaFrameSchemaV19.safeParse(withoutPatches)
        .success,
    ).toBe(false);
    expect(
      hostNotificationsCopyDeltaFrameSchemaV19.safeParse({
        ...copyDelta,
        patches: [{ entryId: "copy-entry-1", readAt: 1.5, resolvedAt: null }],
      }).success,
    ).toBe(false);
  });

  it("rejects null copyVersion and duplicate hiddenIds", () => {
    expect(
      hostNotificationsCopyDeltaFrameSchemaV19.safeParse({
        ...copyDelta,
        copyVersion: null,
      }).success,
    ).toBe(false);
    expect(
      hostNotificationsCopyDeltaFrameSchemaV19.safeParse({
        ...copyDelta,
        hiddenIds: ["same-id", "same-id"],
      }).success,
    ).toBe(false);
  });
});

describe("host.notifications.cloudFeed@1.0 immutable-entry surface", () => {
  const CLOUD_ROW = {
    entryId: "0195a1f0-7c2a-7b1e-9f3d-8a4c1e2b6d70",
    originHostId: "host-a",
    coalesceKey: "approval.requested:chat-1",
    entry: APPROVAL_ENTRY,
    presentation: { epicTitle: "Checkout", chatTitle: "Deploy fix" },
  };

  it("carries entryId, originHostId and coalesceKey on a row - and nothing occurrence-shaped", () => {
    const row = hostNotificationsCloudFeedRowSchema.parse(CLOUD_ROW);

    expect(row.entryId).toBe("0195a1f0-7c2a-7b1e-9f3d-8a4c1e2b6d70");
    expect(row.originHostId).toBe("host-a");
    expect(row.coalesceKey).toBe("approval.requested:chat-1");
    // The retired ordered-replication row fields must not survive parsing:
    // an occurrence token or a per-row revision would reintroduce exactly the
    // guards the immutable-entry model exists to delete.
    expect(Object.hasOwn(row, "occurrenceToken")).toBe(false);
    expect(Object.hasOwn(row, "feedRevision")).toBe(false);
    expect(Object.hasOwn(row, "notificationId")).toBe(false);
  });

  it("treats entryId as opaque - any non-empty string parses, no UUID shape imposed on the client", () => {
    expect(
      hostNotificationsCloudFeedRowSchema.parse({
        ...CLOUD_ROW,
        entryId: "migration-minted-id",
      }).entryId,
    ).toBe("migration-minted-id");
    expect(
      hostNotificationsCloudFeedRowSchema.safeParse({
        ...CLOUD_ROW,
        entryId: "",
      }).success,
    ).toBe(false);
  });

  it("admits only snapshot, connectionState and pong server frames", () => {
    const snapshot =
      hostNotificationsCloudFeedSubscribeServerFrameSchemaV10.parse({
        kind: "snapshot",
        hasBinaryPayload: false,
        connectionState: "connected",
        version: 7,
        rows: [CLOUD_ROW],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
      });
    expect(snapshot.kind === "snapshot" ? snapshot.version : null).toBe(7);
    expect(
      hostNotificationsCloudFeedSubscribeServerFrameSchemaV10.parse({
        kind: "connectionState",
        hasBinaryPayload: false,
        connectionState: "reconnecting",
      }).kind,
    ).toBe("connectionState");
    // No incremental frames exist. A client that cannot apply a delta cannot
    // apply one out of order, drop one, or double-apply one.
    expect(
      hostNotificationsCloudFeedSubscribeServerFrameSchemaV10.safeParse({
        kind: "changes",
        hasBinaryPayload: false,
        connectionState: "connected",
        version: 8,
        rows: [],
        removals: [],
        summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
      }).success,
    ).toBe(false);
  });

  it("addresses a per-entry mutation by entryId alone", () => {
    expect(
      hostNotificationsCloudFeedEntryRequestSchema.parse({
        entryId: "entry-1",
        occurrenceToken: "token-1",
        idempotencyKey: "key-1",
      }),
    ).toEqual({ entryId: "entry-1" });
    expect(
      hostNotificationsCloudFeedEntryRequestSchema.safeParse({}).success,
    ).toBe(false);
  });

  it("bounds clearAll by the observed version, and allows the unbounded null form", () => {
    expect(
      hostNotificationsCloudFeedClearAllRequestSchema.parse({
        observedVersion: 12,
      }).observedVersion,
    ).toBe(12);
    expect(
      hostNotificationsCloudFeedClearAllRequestSchema.parse({
        observedVersion: null,
      }).observedVersion,
    ).toBeNull();
    expect(
      hostNotificationsCloudFeedClearAllRequestSchema.safeParse({
        observedVersion: -1,
      }).success,
    ).toBe(false);
  });

  it("answers released per-entry mutations with a status and a version that is null exactly when unavailable", () => {
    expect(
      hostNotificationsCloudFeedMutationResponseSchema.parse({
        status: "applied",
        version: 9,
      }),
    ).toEqual({ status: "applied", version: 9 });
    expect(
      hostNotificationsCloudFeedMutationResponseSchema.parse({
        status: "unavailable",
        version: null,
      }),
    ).toEqual({ status: "unavailable", version: null });
    expect(
      hostNotificationsCloudFeedMutationResponseSchema.safeParse({
        status: "unsupported",
        version: null,
      }).success,
    ).toBe(false);
    expect(
      hostNotificationsCloudFeedMutationResponseSchema.safeParse({
        status: "applied",
        version: null,
      }).success,
    ).toBe(false);
    expect(
      hostNotificationsCloudFeedMutationResponseSchema.safeParse({
        status: "unavailable",
        version: 9,
      }).success,
    ).toBe(false);
  });

  it("answers the additive cloud mark-all-read operation as unsupported", () => {
    expect(
      hostNotificationsCloudFeedMarkAllReadResponseSchema.parse({
        status: "unsupported",
        version: null,
      }),
    ).toEqual({ status: "unsupported", version: null });
  });

  it("registers the whole family on the unary registry as optional methods", () => {
    expect(
      hostRpcRegistry["host.notifications.cloudFeed.markRead"][1].versions[0]
        .contract,
    ).toBe(hostNotificationsCloudFeedMarkRead);
    expect(
      hostRpcRegistry["host.notifications.cloudFeed.markAllRead"][1].versions[0]
        .contract,
    ).toBe(hostNotificationsCloudFeedMarkAllRead);
    expect(
      hostRpcRegistry["host.notifications.cloudFeed.resolve"][1].versions[0]
        .contract,
    ).toBe(hostNotificationsCloudFeedResolve);
    expect(
      hostRpcRegistry["host.notifications.cloudFeed.clear"][1].versions[0]
        .contract,
    ).toBe(hostNotificationsCloudFeedClear);
    expect(
      hostRpcRegistry["host.notifications.cloudFeed.clearAll"][1].versions[0]
        .contract,
    ).toBe(hostNotificationsCloudFeedClearAll);
    for (const method of [
      "host.notifications.cloudFeed.markRead",
      "host.notifications.cloudFeed.markAllRead",
      "host.notifications.cloudFeed.resolve",
      "host.notifications.cloudFeed.clear",
      "host.notifications.cloudFeed.clearAll",
    ] as const) {
      expect(hostRpcRegistry[method].degrade).toEqual({ kind: "unsupported" });
    }
  });
});

describe("host.notifications registry membership", () => {
  it("registers list majors 1 and 2 with the V10↔V22 upgrade/downgrade bridges", () => {
    expect(
      hostRpcRegistry["host.notifications.list"][1].versions[0].contract,
    ).toBe(hostNotificationsListV10);
    expect(
      hostRpcRegistry["host.notifications.list"][2].versions[0].contract,
    ).toBe(hostNotificationsListV20);
    expect(
      hostRpcRegistry["host.notifications.list"][2].versions[0]
        .upgradeFromPreviousVersion,
    ).toBe(hostNotificationsListUpgradeV10ToV20);
    expect(
      hostRpcRegistry["host.notifications.list"][2].downgradePathsFromLatest[1],
    ).toBe(hostNotificationsListDowngradeV27ToV10);
  });

  it("REFUSES a local-home selector on the v1 bridge instead of widening it to whole-origin", () => {
    // `@1.0` has no durable-home selector, and there is nothing on that line
    // that means "the local partition". Discarding `home` answered a request
    // for ONE partition with every row the host holds plus a whole-origin
    // cursor - and the only caller that sends `home` is merging the result
    // with a cloud lane, so it would have duplicated every cloud-homed row and
    // then paginated the wrong scope. Same treatment the `attention`
    // projection already gets one path up.
    expect(
      hostNotificationsListDowngradeV24ToV10.downgradeRequest({
        filter: "recent",
        limit: 25,
        home: "local",
      }),
    ).toEqual({
      ok: false,
      error: {
        code: "DOWNGRADE_UNSUPPORTED",
        message:
          "The local durable-home projection has no representation in host.notifications.list@1.0",
      },
    });
  });

  it("still bridges a home-less v2.2 request down to v1.0", () => {
    // The refusal above is scoped to the selector, not to the whole minor: a
    // caller that never asked for a partition keeps the released bridge.
    expect(
      hostNotificationsListDowngradeV24ToV10.downgradeRequest({
        filter: "recent",
        limit: 25,
      }),
    ).toEqual({ ok: true, value: { filter: "all", limit: 25 } });
  });

  it("registers one flat unary contract per non-list method", () => {
    expect(
      hostRpcRegistry["host.notifications.markRead"][1].versions[0].contract,
    ).toBe(hostNotificationsMarkRead);
    expect(
      hostRpcRegistry["host.notifications.markAllRead"][1].versions[0].contract,
    ).toBe(hostNotificationsMarkAllRead);
    expect(
      hostRpcRegistry["host.notifications.indicatorState"][1].versions[0]
        .contract,
    ).toBe(hostNotificationsIndicatorStateV10);
    expect(
      hostRpcRegistry["host.notifications.indicatorState"][1].versions[1]
        .contract,
    ).toBe(hostNotificationsIndicatorStateV11);
    expect(
      hostRpcRegistry["host.notifications.indicatorState"][1].versions[2]
        .contract,
    ).toBe(hostNotificationsIndicatorStateV12);
    expect(
      hostRpcRegistry["host.notifications.indicatorState"][1].versions[3]
        .contract,
    ).toBe(hostNotificationsIndicatorStateV13);
    expect(
      hostRpcRegistry["host.notifications.indicatorState"][1].versions[4]
        .contract,
    ).toBe(hostNotificationsIndicatorStateV14);
    expect(hostNotificationsIndicatorState).toBe(
      hostNotificationsIndicatorStateV14,
    );
  });

  it("asks for archived chat ids only on @1.4 and keeps the answer optional", () => {
    const request = {
      epicIds: [],
      chatIds: ["chat-1"],
      chatEpicIds: { "chat-1": "epic-1" },
      includeArchived: true,
    };
    expect(
      hostNotificationsIndicatorStateRequestSchemaV14.parse(request),
    ).toEqual(request);
    expect(
      hostNotificationsIndicatorStateRequestSchemaV14.safeParse({
        ...request,
        includeArchived: false,
      }).success,
    ).toBe(false);

    const response = {
      epics: {},
      chats: {},
      complete: false,
      archivedChatIds: ["chat-1"],
    };
    expect(
      hostNotificationsIndicatorStateResponseSchema.parse(response),
    ).toEqual(response);
    expect(
      hostNotificationsIndicatorStateV13.responseSchema.parse(response),
    ).toEqual({
      epics: {},
      chats: {},
      complete: false,
    });
    expect(
      hostNotificationsIndicatorStateResponseSchema.parse({
        epics: {},
        chats: {},
        complete: false,
      }),
    ).toEqual({ epics: {}, chats: {}, complete: false });
  });

  it("keeps the released feed stream canonical and advertises cloud feed as an optional method", () => {
    expect(hostStreamRpcRegistry["notifications.subscribe"]).toBeDefined();
    expect(
      hostStreamRpcRegistry["host.notifications.subscribe"][1].versions[0]
        .contract,
    ).toBe(hostNotificationsSubscribeV10);
    expect(
      hostStreamRpcRegistry["host.notifications.feed.subscribe"][1].versions[0]
        .contract,
    ).toBe(hostNotificationsFeedSubscribeV10);
    expect(
      Object.hasOwn(
        hostStreamRpcRegistry["host.notifications.feed.subscribe"],
        "2",
      ),
    ).toBe(false);
    expect(
      hostStreamRpcRegistry["host.notifications.cloudFeed.subscribe"][1]
        .versions[0].contract,
    ).toBe(hostNotificationsCloudFeedSubscribeV10);
  });

  it("keeps the local-feed method compatible in both directions while cloud feed remains explicitly unsupported by an old peer", () => {
    const currentManifest = buildStreamManifest(
      hostStreamRpcRegistry,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    const {
      ["host.notifications.cloudFeed.subscribe"]: _cloudFeed,
      ...oldManifest
    } = currentManifest;

    expect(
      checkStreamMethodCompatibility(
        hostStreamRpcRegistry,
        currentManifest,
        oldManifest,
        "host",
        "host.notifications.feed.subscribe",
      ),
    ).toEqual({ ok: true });
    expect(
      checkStreamMethodCompatibility(
        hostStreamRpcRegistry,
        oldManifest,
        currentManifest,
        "client",
        "host.notifications.feed.subscribe",
      ),
    ).toEqual({ ok: true });
    expect(
      checkStreamMethodCompatibility(
        hostStreamRpcRegistry,
        currentManifest,
        oldManifest,
        "client",
        "host.notifications.cloudFeed.subscribe",
      ),
    ).toMatchObject({
      ok: false,
      details: {
        code: "INCOMPATIBLE",
        upgradeGuidance: { hostShouldUpgrade: true },
      },
    });
  });
});

/**
 * Ticket 11 (cross-host browser): the parked-session kind is carried only by
 * the newest version of each surface. A released peer must never be handed a
 * row its closed entry union cannot represent - the failure mode there is a
 * 500 or a reconnect loop, not a missing row.
 */
describe("browser.human.needed stays off every released contract", () => {
  const PARKED_ENTRY = {
    id: "entry-parked",
    updatedAt: 1_700_000_000_000,
    readAt: null,
    sourceRef: "session-9",
    epicId: "epic-1",
    chatId: "chat-1",
    kind: "browser.human.needed",
    severity: "needs_action",
    outcome: null,
    resolvedAt: null,
    payload: {
      kind: "browser_human_needed",
      epicId: "epic-1",
      chatId: "chat-1",
      sessionId: "session-9",
      tabId: "tab-3",
      reason: "sign in to example.com",
    },
  };

  it("is absent from the released kind list and the released entry union", () => {
    expect(RELEASED_HOST_NOTIFICATION_KINDS).not.toContain(
      "browser.human.needed",
    );
    expect(ALL_HOST_NOTIFICATION_KINDS).toContain("browser.human.needed");
    expect(hostNotificationEntrySchema.safeParse(PARKED_ENTRY).success).toBe(
      false,
    );
    // `@2.1` shipped without this arm and stays frozen; `@2.2` is the widening.
    expect(hostNotificationEntrySchemaV21.safeParse(PARKED_ENTRY).success).toBe(
      false,
    );
    expect(hostNotificationEntrySchemaV22.safeParse(PARKED_ENTRY).success).toBe(
      true,
    );
  });

  it("is hidden from every released version and visible only on the newest", () => {
    const released: ReadonlyArray<{
      readonly surface: HostNotificationsSurface;
      readonly major: number;
      readonly minor: number;
    }> = [
      { surface: { method: "host.notifications.list" }, major: 1, minor: 0 },
      { surface: { method: "host.notifications.list" }, major: 2, minor: 0 },
      { surface: { method: "host.notifications.list" }, major: 2, minor: 1 },
      {
        surface: { method: "host.notifications.subscribe" },
        major: 1,
        minor: 0,
      },
      {
        surface: { method: "host.notifications.feed.subscribe" },
        major: 1,
        minor: 0,
      },
      {
        surface: { method: "host.notifications.feed.subscribe" },
        major: 1,
        minor: 1,
      },
      {
        surface: { method: "host.notifications.cloudFeed.subscribe" },
        major: 1,
        minor: 0,
      },
    ];
    for (const { surface, major, minor } of released) {
      expect(
        visibleHostNotificationKinds(surface, { major, minor }),
      ).not.toContain("browser.human.needed");
      expect(hiddenHostNotificationKinds(surface, { major, minor })).toContain(
        "browser.human.needed",
      );
    }
    const newest: ReadonlyArray<{
      readonly surface: HostNotificationsSurface;
      readonly major: number;
      readonly minor: number;
    }> = [
      { surface: { method: "host.notifications.list" }, major: 2, minor: 2 },
      {
        surface: { method: "host.notifications.feed.subscribe" },
        major: 1,
        minor: 2,
      },
      // The cloud feed's `@1.1` has not shipped, so it grows in place.
      {
        surface: { method: "host.notifications.cloudFeed.subscribe" },
        major: 1,
        minor: 1,
      },
    ];
    for (const { surface, major, minor } of newest) {
      expect(visibleHostNotificationKinds(surface, { major, minor })).toContain(
        "browser.human.needed",
      );
    }
  });
});

describe("access.readonly.retired is center-only: cloudFeed@1.8+ only, every other surface unchanged", () => {
  it("the ordinary host feed (list, feed.subscribe, the frozen legacy stream) never carries it, at any negotiated version", () => {
    const ordinary: ReadonlyArray<{
      readonly surface: HostNotificationsSurface;
      readonly major: number;
      readonly minor: number;
    }> = [
      { surface: { method: "host.notifications.list" }, major: 1, minor: 0 },
      { surface: { method: "host.notifications.list" }, major: 2, minor: 6 },
      // An unknown future minor falls through to the released set, never to
      // everything this build knows.
      { surface: { method: "host.notifications.list" }, major: 2, minor: 99 },
      {
        surface: { method: "host.notifications.feed.subscribe" },
        major: 1,
        minor: 0,
      },
      {
        surface: { method: "host.notifications.feed.subscribe" },
        major: 1,
        minor: 8,
      },
      {
        surface: { method: "host.notifications.subscribe" },
        major: 1,
        minor: 0,
      },
    ];
    for (const { surface, major, minor } of ordinary) {
      expect(
        visibleHostNotificationKinds(surface, { major, minor }),
      ).not.toContain("access.readonly.retired");
    }
  });

  it("the cloud relay withholds it through @1.7 and carries it from @1.8 onward", () => {
    const surface: HostNotificationsSurface = {
      method: "host.notifications.cloudFeed.subscribe",
    };
    for (const minor of [0, 1, 2, 3, 4, 5, 6, 7]) {
      expect(
        visibleHostNotificationKinds(surface, { major: 1, minor }),
      ).not.toContain("access.readonly.retired");
    }
    for (const minor of [8, 9]) {
      expect(
        visibleHostNotificationKinds(surface, { major: 1, minor }),
      ).toContain("access.readonly.retired");
    }
  });
});

const COLLAB_KINDS = [
  "collab.invited",
  "collab.role.changed",
  "collab.revoked",
  "collab.thread.created",
  "collab.comment.added",
  "collab.thread.resolved",
  "collab.thread.deleted",
] as const;

describe("collab.* kinds are cloud-only: cloudFeed@1.9+ only, every other surface unchanged", () => {
  it("ordinary host surfaces never carry collab kinds at any negotiated version", () => {
    const ordinary: ReadonlyArray<{
      readonly surface: HostNotificationsSurface;
      readonly major: number;
      readonly minor: number;
    }> = [
      { surface: { method: "host.notifications.list" }, major: 1, minor: 0 },
      { surface: { method: "host.notifications.list" }, major: 2, minor: 6 },
      { surface: { method: "host.notifications.list" }, major: 2, minor: 99 },
      {
        surface: { method: "host.notifications.feed.subscribe" },
        major: 1,
        minor: 0,
      },
      {
        surface: { method: "host.notifications.feed.subscribe" },
        major: 1,
        minor: 10,
      },
      {
        surface: { method: "host.notifications.subscribe" },
        major: 1,
        minor: 0,
      },
    ];
    for (const { surface, major, minor } of ordinary) {
      const visible = visibleHostNotificationKinds(surface, { major, minor });
      for (const kind of COLLAB_KINDS) {
        expect(visible).not.toContain(kind);
      }
    }
  });

  it("the cloud relay withholds collab kinds through @1.8 and carries them from @1.9 onward", () => {
    const surface: HostNotificationsSurface = {
      method: "host.notifications.cloudFeed.subscribe",
    };
    for (const minor of [0, 1, 2, 3, 4, 5, 6, 7, 8]) {
      const visible = visibleHostNotificationKinds(surface, {
        major: 1,
        minor,
      });
      for (const kind of COLLAB_KINDS) {
        expect(visible).not.toContain(kind);
      }
    }
    for (const minor of [9, 10]) {
      const visible = visibleHostNotificationKinds(surface, {
        major: 1,
        minor,
      });
      for (const kind of COLLAB_KINDS) {
        expect(visible).toContain(kind);
      }
    }
  });

  it("formats presentation copy for known collab payloads and falls back safely when malformed", () => {
    const base = {
      id: "collab-entry-1",
      updatedAt: 1_700_000_000_000,
      readAt: null,
      sourceRef: "epic-1",
      epicId: "epic-1",
      chatId: null,
      outcome: "completed" as const,
    };
    expect(
      formatHostNotificationPresentation({
        ...base,
        kind: "collab.invited",
        severity: "needs_action",
        payload: {
          kind: "collab_invited",
          epicId: "epic-1",
          actorName: "Alice",
        },
      }),
    ).toEqual({
      title: "Collaboration",
      body: "Alice invited you to a task",
    });
    expect(
      formatHostNotificationPresentation({
        ...base,
        kind: "collab.role.changed",
        severity: "info",
        payload: {
          kind: "collab_role_changed",
          epicId: "epic-1",
          actorName: "Alice",
          newRole: "editor",
        },
      }),
    ).toEqual({
      title: "Collaboration",
      body: 'Alice changed your role in a task to "editor"',
    });
    expect(
      formatHostNotificationPresentation({
        ...base,
        kind: "collab.thread.created",
        severity: "info",
        payload: {
          kind: "collab_thread_created",
          epicId: "epic-1",
          artifactType: "spec",
          artifactId: "art-1",
          threadId: "th-1",
          actorName: "Bob",
        },
      }),
    ).toEqual({
      title: "Collaboration",
      body: "Bob mentioned you in a comment on a task",
    });
    expect(
      formatHostNotificationPresentation({
        ...base,
        kind: "collab.revoked",
        severity: "info",
        payload: {},
      }),
    ).toEqual({
      title: "Collaboration",
      body: "Your access to a task was removed",
    });
  });
});

describe("a2a.review.decided is cloud-only: cloudFeed@1.11 only, every other surface hides it", () => {
  const ENTRY = {
    id: "a2a-review-entry-1",
    updatedAt: 1_700_000_000_000,
    readAt: null,
    epicId: "epic-1",
    chatId: "chat-1",
    kind: "a2a.review.decided" as const,
    sourceRef: "a2a-review:review-1",
    severity: "info" as const,
    outcome: "completed" as const,
    payload: {
      kind: "a2a_review_decided",
      reviewId: "review-1",
      decision: "approved",
      epicId: "epic-1",
      chatId: "chat-1",
      hostId: "host-1",
      surface: "chat",
    },
  };

  it("parses on the V211 entry union and is refused by the frozen V210 one", () => {
    expect(hostNotificationCloudEntrySchemaV211.safeParse(ENTRY).success).toBe(
      true,
    );
    expect(hostNotificationCloudEntrySchemaV210.safeParse(ENTRY).success).toBe(
      false,
    );
  });

  it("carries the row on a @1.11 frame and refuses it on a @1.10 frame", () => {
    const frame = {
      kind: "snapshot",
      hasBinaryPayload: false,
      connectionState: "connected",
      version: 1,
      rows: [
        {
          entryId: "entry-1",
          originHostId: "00000000-0000-0000-0000-000000000000",
          coalesceKey: "a2a-review:review-1",
          entry: ENTRY,
          presentation: { epicTitle: null, chatTitle: null },
        },
      ],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
    };
    expect(
      hostNotificationsCloudFeedSubscribeServerFrameSchemaV111.safeParse(frame)
        .success,
    ).toBe(true);
    expect(
      hostNotificationsCloudFeedSubscribeServerFrameSchemaV110.safeParse(frame)
        .success,
    ).toBe(false);
  });

  it("is hidden at cloudFeed @1.10 and visible from @1.11", () => {
    const surface: HostNotificationsSurface = {
      method: "host.notifications.cloudFeed.subscribe",
    };
    const at10 = { major: 1, minor: 10 };
    expect(visibleHostNotificationKinds(surface, at10)).not.toContain(
      "a2a.review.decided",
    );
    expect(hiddenHostNotificationKinds(surface, at10)).toContain(
      "a2a.review.decided",
    );
    for (const minor of [11, 12]) {
      const version = { major: 1, minor };
      expect(visibleHostNotificationKinds(surface, version)).toContain(
        "a2a.review.decided",
      );
      expect(hiddenHostNotificationKinds(surface, version)).not.toContain(
        "a2a.review.decided",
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
        "a2a.review.decided",
      );
      expect(hiddenHostNotificationKinds(surface, version)).toContain(
        "a2a.review.decided",
      );
    }
  });
});
