import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import {
  ALL_HOST_NOTIFICATION_KINDS,
  RELEASED_HOST_NOTIFICATION_KINDS,
  RETIRED_HOST_NOTIFICATION_KINDS,
  formatHostNotificationPresentation,
  hiddenHostNotificationKinds,
  hostNotificationEntrySchema,
  hostNotificationEntrySchemaV21,
  hostNotificationEntrySchemaV22,
  hostNotificationCloudEntrySchemaV217,
  hostNotificationsCloudFeedSubscribeServerFrameSchemaV10,
  hostNotificationsCloudFeedSubscribeServerFrameSchemaV11,
  hostNotificationsCloudFeedSubscribeServerFrameSchemaV12,
  hostNotificationsCloudFeedSubscribeV10,
  hostNotificationsCloudFeedSubscribeV11,
  hostNotificationsCloudFeedSubscribeV12,
  hostNotificationsCloudFeedSubscribeV13,
  hostNotificationsCloudFeedSubscribeV14,
  hostNotificationsCloudFeedSubscribeV15,
  hostNotificationsCloudFeedSubscribeV16,
  hostNotificationsCloudFeedSubscribeV17,
  hostNotificationsCloudFeedSubscribeV18,
  hostNotificationsCloudFeedSubscribeV19,
  hostNotificationsCloudFeedSubscribeV110,
  hostNotificationsCloudFeedSubscribeV111,
  hostNotificationsCloudFeedSubscribeV112,
  hostNotificationsCloudFeedSubscribeV113,
  hostNotificationsCloudFeedSubscribeV114,
  hostNotificationsCloudFeedSubscribeV115,
  hostNotificationsCloudFeedSubscribeV116,
  hostNotificationsCloudFeedSubscribeV117,
  hostNotificationsFeedSubscribeV10,
  hostNotificationsFeedSubscribeV11,
  hostNotificationsFeedSubscribeV12,
  hostNotificationsFeedSubscribeV13,
  hostNotificationsFeedSubscribeV14,
  hostNotificationsFeedSubscribeV15,
  hostNotificationsFeedSubscribeV16,
  hostNotificationsFeedSubscribeV17,
  hostNotificationsFeedSubscribeV18,
  hostNotificationsFeedSubscribeV19,
  hostNotificationsFeedSubscribeV110,
  hostNotificationsFeedSubscribeV111,
  hostNotificationsFeedSubscribeV112,
  HOST_NOTIFICATIONS_FEED_COPY_DELTA_MINOR,
  hostNotificationsSubscribeServerFrameSchemaV12,
  hostNotificationsSubscribeServerFrameSchemaV13,
  HOST_NOTIFICATIONS_FEED_PARTITION_SNAPSHOT_MINOR,
  hostNotificationsListDowngradeV28ToV10,
  hostNotificationsListUpgradeV24ToV25,
  hostNotificationsListUpgradeV25ToV26,
  hostNotificationsListUpgradeV26ToV27,
  hostNotificationsListV25,
  hostNotificationsListV26,
  hostNotificationsListV27,
  hostNotificationsListV28,
  hostNotificationsListUpgradeV27ToV28,
  hostNotificationsListResponseSchema,
  hostNotificationsListResponseSchemaV10,
  hostNotificationsListResponseSchemaV21,
  hostNotificationsListUpgradeV20ToV21,
  hostNotificationsListUpgradeV21ToV22,
  hostNotificationsListUpgradeV22ToV23,
  hostNotificationsListUpgradeV23ToV24,
  hostNotificationsListV20,
  hostNotificationsListV21,
  hostNotificationsListV22,
  hostNotificationsListV23,
  hostNotificationsListV24,
  hostNotificationsSubscribeServerFrameSchema,
  hostNotificationsSubscribeServerFrameSchemaV10,
  hostNotificationsSubscribeServerFrameSchemaV11,
  hostOperationKnownCopy,
  isReleasedHostNotificationEntry,
  parseHostOperationCommonPayload,
  parseKnownHostNotificationPayload,
  streamCarriesChannelEmissionFrame,
  visibleHostNotificationKinds,
  type HostNotificationEntryV21,
} from "@traycer/protocol/host/notifications/contracts";
import { toCanonicalJsonSchema } from "@traycer/protocol/framework/json-schema-fingerprint";
import { FEEDBACK_DRAFTED_ENTRY } from "./notification-kind-test-fixtures";

/**
 * The one-time compatibility cutover for `host.operation.finished`.
 *
 * A leaked arm is not a hidden row: on the unary path the host re-parses its
 * downgraded result against the caller's own contract and answers 500 for the
 * whole page; on the feed path a failed frame parse reads as connection
 * corruption and the client reconnects into a snapshot carrying the same row.
 * These tests pin the boundary that makes that unreachable.
 */

const AGENT_STOPPED_ENTRY = {
  id: "agent.stopped:chat-1",
  updatedAt: 1_700_000_000_000,
  readAt: null,
  sourceRef: "chat-1",
  severity: "done" as const,
  epicId: "epic-1",
  chatId: "chat-1",
  kind: "agent.stopped" as const,
  outcome: "completed" as const,
  payload: { outcome: "completed" as const },
};

const OPERATION_FINISHED_ENTRY = {
  id: "worktree.deletion:2f1d0a2c-0000-4000-8000-000000000000",
  updatedAt: 1_700_000_000_001,
  readAt: null,
  sourceRef: "2f1d0a2c-0000-4000-8000-000000000000",
  severity: "done" as const,
  epicId: null,
  chatId: null,
  kind: "host.operation.finished" as const,
  outcome: "completed" as const,
  payload: {
    operation: "some.future.operation",
    title: "Deleted 3 worktrees",
    message: "All 3 worktrees were removed.",
  },
};

describe("host.operation.finished outer arm", () => {
  it("is rejected by every released entry parser and accepted by @2.1", () => {
    expect(
      hostNotificationEntrySchema.safeParse(OPERATION_FINISHED_ENTRY).success,
    ).toBe(false);
    expect(
      hostNotificationEntrySchemaV21.safeParse(OPERATION_FINISHED_ENTRY)
        .success,
    ).toBe(true);
  });

  it("keeps every released arm parsing identically on both unions", () => {
    expect(hostNotificationEntrySchema.parse(AGENT_STOPPED_ENTRY)).toEqual(
      hostNotificationEntrySchemaV21.parse(AGENT_STOPPED_ENTRY),
    );
  });

  it("carries no resolvedAt, operation name, or structured detail", () => {
    const parsed = hostNotificationEntrySchemaV21.parse({
      ...OPERATION_FINISHED_ENTRY,
      resolvedAt: 1_700_000_000_002,
      destination: { kind: "hostSurface" },
    });
    expect(parsed).not.toHaveProperty("resolvedAt");
    expect(parsed).not.toHaveProperty("destination");
    expect(parsed.kind).toBe("host.operation.finished");
  });

  it("accepts both terminal outcomes and rejects a null one", () => {
    for (const outcome of ["completed", "errored", "stopped"] as const) {
      expect(
        hostNotificationEntrySchemaV21.safeParse({
          ...OPERATION_FINISHED_ENTRY,
          outcome,
        }).success,
      ).toBe(true);
    }
    expect(
      hostNotificationEntrySchemaV21.safeParse({
        ...OPERATION_FINISHED_ENTRY,
        outcome: null,
      }).success,
    ).toBe(false);
  });

  it("narrows back to the released union", () => {
    expect(
      isReleasedHostNotificationEntry(
        hostNotificationEntrySchemaV21.parse(AGENT_STOPPED_ENTRY),
      ),
    ).toBe(true);
    expect(
      isReleasedHostNotificationEntry(
        hostNotificationEntrySchemaV21.parse(OPERATION_FINISHED_ENTRY),
      ),
    ).toBe(false);
  });
});

describe("released schemas stay frozen", () => {
  it("leaves list @1.0 / @2.0 responses unable to carry the new arm", () => {
    const page = { entries: [OPERATION_FINISHED_ENTRY], nextCursor: null };
    expect(hostNotificationsListResponseSchemaV10.safeParse(page).success).toBe(
      false,
    );
    expect(hostNotificationsListResponseSchema.safeParse(page).success).toBe(
      false,
    );
    expect(hostNotificationsListResponseSchemaV21.safeParse(page).success).toBe(
      true,
    );
  });

  it("leaves every released feed frame unable to carry the new arm", () => {
    const upserted = {
      kind: "upserted" as const,
      hasBinaryPayload: false as const,
      entry: OPERATION_FINISHED_ENTRY,
      removedIds: [],
      summary: { unreadCount: 1, attentionCount: 0 },
    };
    expect(
      hostNotificationsSubscribeServerFrameSchema.safeParse(upserted).success,
    ).toBe(false);
    expect(
      hostNotificationsSubscribeServerFrameSchemaV11.safeParse(upserted)
        .success,
    ).toBe(true);
    expect(
      hostNotificationsSubscribeServerFrameSchemaV10.safeParse({
        kind: "upserted",
        hasBinaryPayload: false,
        entry: OPERATION_FINISHED_ENTRY,
      }).success,
    ).toBe(false);
  });

  it("leaves the cloud feed @1.0 frame unable to carry the new arm, @1.1 able", () => {
    const snapshot = (rows: unknown[]): unknown => ({
      kind: "snapshot",
      hasBinaryPayload: false,
      connectionState: "connected",
      version: 3,
      rows,
      summary: { totalCount: rows.length, unreadCount: 1, attentionCount: 0 },
    });
    const row = {
      entryId: "0195a1f0-0001-7000-8000-00000000000a",
      originHostId: "host-a",
      coalesceKey: "worktree.deletion:wt-1",
      entry: OPERATION_FINISHED_ENTRY,
      presentation: { epicTitle: null, chatTitle: null },
    };
    // The live bug this pins against: the cloud relay validated every row
    // against the frozen V1 union, so this exact row was silently dropped
    // AFTER being counted into the badge.
    expect(
      hostNotificationsCloudFeedSubscribeServerFrameSchemaV10.safeParse(
        snapshot([row]),
      ).success,
    ).toBe(false);
    expect(
      hostNotificationsCloudFeedSubscribeServerFrameSchemaV11.safeParse(
        snapshot([row]),
      ).success,
    ).toBe(true);
  });

  it("keeps the released contracts byte-identical to their frozen sources", () => {
    const dump = (schema: z.ZodType): unknown =>
      toCanonicalJsonSchema(schema, { unrepresentable: "any" });
    // The `@1.0` feed and the `@1.1` feed share one open request and one
    // client frame union; only the server frame widens.
    expect(dump(hostNotificationsFeedSubscribeV10.openRequestSchema)).toEqual(
      dump(hostNotificationsFeedSubscribeV11.openRequestSchema),
    );
    expect(dump(hostNotificationsFeedSubscribeV10.clientFrameSchema)).toEqual(
      dump(hostNotificationsFeedSubscribeV11.clientFrameSchema),
    );
    expect(
      dump(hostNotificationsFeedSubscribeV10.serverFrameSchema),
    ).not.toEqual(dump(hostNotificationsFeedSubscribeV11.serverFrameSchema));
    // Same discipline for the cloud feed's own minor pair.
    expect(
      dump(hostNotificationsCloudFeedSubscribeV10.openRequestSchema),
    ).toEqual(dump(hostNotificationsCloudFeedSubscribeV11.openRequestSchema));
    expect(
      dump(hostNotificationsCloudFeedSubscribeV10.clientFrameSchema),
    ).toEqual(dump(hostNotificationsCloudFeedSubscribeV11.clientFrameSchema));
    expect(
      dump(hostNotificationsCloudFeedSubscribeV10.serverFrameSchema),
    ).not.toEqual(
      dump(hostNotificationsCloudFeedSubscribeV11.serverFrameSchema),
    );
    // Requests are untouched by the response widening.
    expect(dump(hostNotificationsListV20.requestSchema)).toEqual(
      dump(hostNotificationsListV21.requestSchema),
    );
  });
});

describe("registry wiring", () => {
  it("advertises @2.8 as the canonical list minor with @2.0-@2.7 still installed", () => {
    const line = hostRpcRegistry["host.notifications.list"][2];
    expect(line.latestMinor).toBe(8);
    expect(line.versions[8].contract).toBe(hostNotificationsListV28);
    expect(line.versions[8].upgradeFromPreviousVersion).toBe(
      hostNotificationsListUpgradeV27ToV28,
    );
    expect(line.versions[7].contract).toBe(hostNotificationsListV27);
    expect(line.versions[7].upgradeFromPreviousVersion).toBe(
      hostNotificationsListUpgradeV26ToV27,
    );
    expect(line.versions[6].contract).toBe(hostNotificationsListV26);
    expect(line.versions[6].upgradeFromPreviousVersion).toBe(
      hostNotificationsListUpgradeV25ToV26,
    );
    expect(line.versions[5].contract).toBe(hostNotificationsListV25);
    expect(line.versions[5].upgradeFromPreviousVersion).toBe(
      hostNotificationsListUpgradeV24ToV25,
    );
    expect(line.versions[4].contract).toBe(hostNotificationsListV24);
    expect(line.versions[4].upgradeFromPreviousVersion).toBe(
      hostNotificationsListUpgradeV23ToV24,
    );
    expect(line.versions[3].contract).toBe(hostNotificationsListV23);
    expect(line.versions[3].upgradeFromPreviousVersion).toBe(
      hostNotificationsListUpgradeV22ToV23,
    );
    expect(line.versions[0].contract).toBe(hostNotificationsListV20);
    expect(line.versions[1].contract).toBe(hostNotificationsListV21);
    expect(line.versions[2].contract).toBe(hostNotificationsListV22);
    expect(line.versions[1].upgradeFromPreviousVersion).toBe(
      hostNotificationsListUpgradeV20ToV21,
    );
    expect(line.versions[2].upgradeFromPreviousVersion).toBe(
      hostNotificationsListUpgradeV21ToV22,
    );
    expect(line.downgradePathsFromLatest[1]).toBe(
      hostNotificationsListDowngradeV28ToV10,
    );
  });

  it("advertises feed @1.12 with @1.0-@1.11 still installed for older peers", () => {
    const line = hostStreamRpcRegistry["host.notifications.feed.subscribe"][1];
    expect(line.latestMinor).toBe(12);
    expect(line.versions[12].contract).toBe(hostNotificationsFeedSubscribeV112);
    expect(line.versions[11].contract).toBe(hostNotificationsFeedSubscribeV111);
    expect(line.versions[10].contract).toBe(hostNotificationsFeedSubscribeV110);
    expect(line.versions[9].contract).toBe(hostNotificationsFeedSubscribeV19);
    expect(line.versions[8].contract).toBe(hostNotificationsFeedSubscribeV18);
    expect(line.versions[7].contract).toBe(hostNotificationsFeedSubscribeV17);
    expect(line.versions[6].contract).toBe(hostNotificationsFeedSubscribeV16);
    expect(line.versions[5].contract).toBe(hostNotificationsFeedSubscribeV15);
    expect(line.versions[4].contract).toBe(hostNotificationsFeedSubscribeV14);
    expect(line.versions[0].contract).toBe(hostNotificationsFeedSubscribeV10);
    expect(line.versions[1].contract).toBe(hostNotificationsFeedSubscribeV11);
    expect(line.versions[2].contract).toBe(hostNotificationsFeedSubscribeV12);
    expect(line.versions[3].contract).toBe(hostNotificationsFeedSubscribeV13);
    // The emission gate and the union are one fact: a floor pointing at a
    // minor this line does not install would refuse `partitionSnapshot` to
    // every peer, silently and forever. `@1.3` is that floor; `@1.4` and `@1.5`
    // above it keep the frame (`@1.4` widens the entry union, `@1.5` adds a
    // client frame).
    expect(HOST_NOTIFICATIONS_FEED_PARTITION_SNAPSHOT_MINOR).toBe(3);
    expect(line.latestMinor).toBeGreaterThanOrEqual(
      HOST_NOTIFICATIONS_FEED_PARTITION_SNAPSHOT_MINOR,
    );
  });

  it("gates copyDelta on an installed minor that includes it", () => {
    const line = hostStreamRpcRegistry["host.notifications.feed.subscribe"][1];
    const copyDelta = {
      kind: "copyDelta",
      hasBinaryPayload: false,
      rows: [FEEDBACK_DRAFTED_ENTRY],
      patches: [{ entryId: "copy-entry-1", readAt: null, resolvedAt: null }],
      hiddenIds: ["copy-entry-hidden"],
      copyVersion: 0,
    };

    expect(HOST_NOTIFICATIONS_FEED_COPY_DELTA_MINOR).toBe(9);
    expect(
      line.versions[
        HOST_NOTIFICATIONS_FEED_COPY_DELTA_MINOR
      ]!.contract.serverFrameSchema.safeParse(copyDelta).success,
    ).toBe(true);
    expect(
      line.versions[8]!.contract.serverFrameSchema.safeParse(copyDelta).success,
    ).toBe(false);
  });

  it("allows serving null only on the copy-delta feed minor", () => {
    const line = hostStreamRpcRegistry["host.notifications.feed.subscribe"][1];
    const frame = {
      kind: "cloudLanePresence",
      hasBinaryPayload: false,
      serving: null,
      copyVersion: 0,
    };

    expect(
      line.versions[
        HOST_NOTIFICATIONS_FEED_COPY_DELTA_MINOR
      ]!.contract.clientFrameSchema.safeParse(frame).success,
    ).toBe(true);
    expect(
      line.versions[8]!.contract.clientFrameSchema.safeParse(frame).success,
    ).toBe(false);
  });

  /**
   * `@1.2` shipped in cli-v1.3.0, so it is frozen at the shape that release
   * published - which does NOT include `partitionSnapshot`. The variant sat
   * there while `@1.2` was still unreleased and moved up when it shipped; this
   * is what stops it moving back.
   */
  it("keeps partitionSnapshot off the shipped @1.2 union and on @1.3", () => {
    const kindsOf = (union: {
      readonly options: ReadonlyArray<{
        readonly shape: { readonly kind: { readonly value: string } };
      }>;
    }): string[] => union.options.map((option) => option.shape.kind.value);
    expect(
      kindsOf(hostNotificationsSubscribeServerFrameSchemaV12),
    ).not.toContain("partitionSnapshot");
    expect(kindsOf(hostNotificationsSubscribeServerFrameSchemaV13)).toContain(
      "partitionSnapshot",
    );
  });

  it("keeps the legacy subscribe stream frozen at @1.0", () => {
    const line = hostStreamRpcRegistry["host.notifications.subscribe"][1];
    expect(line.latestMinor).toBe(0);
    expect(Object.keys(line.versions)).toEqual(["0"]);
  });

  it("advertises cloud feed @1.17 with the prior minors installed for older peers", () => {
    const line =
      hostStreamRpcRegistry["host.notifications.cloudFeed.subscribe"][1];
    expect(line.latestMinor).toBe(17);
    expect(line.versions[17].contract).toBe(
      hostNotificationsCloudFeedSubscribeV117,
    );
    expect(line.versions[16].contract).toBe(
      hostNotificationsCloudFeedSubscribeV116,
    );
    expect(line.versions[15].contract).toBe(
      hostNotificationsCloudFeedSubscribeV115,
    );
    expect(line.versions[14].contract).toBe(
      hostNotificationsCloudFeedSubscribeV114,
    );
    expect(line.versions[13].contract).toBe(
      hostNotificationsCloudFeedSubscribeV113,
    );
    expect(line.versions[12].contract).toBe(
      hostNotificationsCloudFeedSubscribeV112,
    );
    expect(line.versions[11].contract).toBe(
      hostNotificationsCloudFeedSubscribeV111,
    );
    expect(line.versions[10].contract).toBe(
      hostNotificationsCloudFeedSubscribeV110,
    );
    expect(line.versions[9].contract).toBe(
      hostNotificationsCloudFeedSubscribeV19,
    );
    expect(line.versions[8].contract).toBe(
      hostNotificationsCloudFeedSubscribeV18,
    );
    expect(line.versions[7].contract).toBe(
      hostNotificationsCloudFeedSubscribeV17,
    );
    expect(line.versions[6].contract).toBe(
      hostNotificationsCloudFeedSubscribeV16,
    );
    expect(line.versions[5].contract).toBe(
      hostNotificationsCloudFeedSubscribeV15,
    );
    expect(line.versions[4].contract).toBe(
      hostNotificationsCloudFeedSubscribeV14,
    );
    expect(line.versions[3].contract).toBe(
      hostNotificationsCloudFeedSubscribeV13,
    );
    expect(line.versions[0].contract).toBe(
      hostNotificationsCloudFeedSubscribeV10,
    );
    expect(line.versions[1].contract).toBe(
      hostNotificationsCloudFeedSubscribeV11,
    );
    expect(line.versions[2].contract).toBe(
      hostNotificationsCloudFeedSubscribeV12,
    );
  });

  /**
   * `@1.2` re-mints this branch's partition snapshot above mainline's own
   * `@1.1`. The regression it guards: extending the `@1.0` snapshot instead of
   * the `@1.1` one would hand a LATER minor a NARROWER `entry` union than the
   * minor below it, so a `host.operation.finished` row that `@1.1` accepts
   * would be dropped by `@1.2` - a silent downgrade for the newest peers.
   */
  it("keeps @1.2 a superset of @1.1, on both of its snapshot arms", () => {
    const row = {
      entryId: "0195a1f0-0001-7000-8000-00000000000a",
      originHostId: "host-a",
      coalesceKey: "worktree.deletion:wt-1",
      entry: OPERATION_FINISHED_ENTRY,
      presentation: { epicTitle: null, chatTitle: null },
    };
    const base = {
      hasBinaryPayload: false,
      connectionState: "connected",
      version: 3,
      rows: [row],
      summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
    };
    // The arm inherited from @1.1 keeps carrying the widened entry union.
    expect(
      hostNotificationsCloudFeedSubscribeServerFrameSchemaV12.safeParse({
        ...base,
        kind: "snapshot",
      }).success,
    ).toBe(true);
    // ...and so does the arm @1.2 adds, which is the whole point of extending
    // the @1.1 snapshot rather than the @1.0 one.
    const partitionSnapshot = {
      ...base,
      kind: "partitionSnapshot",
      partition: { home: "cloud", order: 1, nextCursor: null },
    };
    expect(
      hostNotificationsCloudFeedSubscribeServerFrameSchemaV12.safeParse(
        partitionSnapshot,
      ).success,
    ).toBe(true);
    // The new arm is genuinely new: @1.1 cannot represent it.
    expect(
      hostNotificationsCloudFeedSubscribeServerFrameSchemaV11.safeParse(
        partitionSnapshot,
      ).success,
    ).toBe(false);
  });
});

describe("negotiated-version visibility projection", () => {
  it("hides the new kind from every released version and shows it on the successors", () => {
    const cases: ReadonlyArray<{
      readonly surface: Parameters<typeof visibleHostNotificationKinds>[0];
      readonly version: { major: number; minor: number };
      readonly sees: boolean;
    }> = [
      {
        surface: { method: "host.notifications.list" },
        version: { major: 1, minor: 0 },
        sees: false,
      },
      {
        surface: { method: "host.notifications.list" },
        version: { major: 2, minor: 0 },
        sees: false,
      },
      {
        surface: { method: "host.notifications.list" },
        version: { major: 2, minor: 1 },
        sees: true,
      },
      {
        surface: { method: "host.notifications.feed.subscribe" },
        version: { major: 1, minor: 0 },
        sees: false,
      },
      {
        surface: { method: "host.notifications.feed.subscribe" },
        version: { major: 1, minor: 1 },
        sees: true,
      },
      {
        surface: { method: "host.notifications.subscribe" },
        version: { major: 1, minor: 0 },
        sees: false,
      },
      {
        surface: { method: "host.notifications.cloudFeed.subscribe" },
        version: { major: 1, minor: 0 },
        sees: false,
      },
      {
        surface: { method: "host.notifications.cloudFeed.subscribe" },
        version: { major: 1, minor: 1 },
        sees: true,
      },
    ];
    for (const { surface, version, sees } of cases) {
      const visible = visibleHostNotificationKinds(surface, version);
      const hidden = hiddenHostNotificationKinds(surface, version);
      expect(visible.includes("host.operation.finished")).toBe(sees);
      expect(hidden.includes("host.operation.finished")).toBe(!sees);
      // Released kinds are visible on every version, always.
      for (const kind of RELEASED_HOST_NOTIFICATION_KINDS) {
        expect(visible).toContain(kind);
        expect(hidden).not.toContain(kind);
      }
      expect([...visible, ...hidden].sort()).toEqual(
        [...ALL_HOST_NOTIFICATION_KINDS].sort(),
      );
    }
  });

  it("fails closed for an unknown future major on every surface", () => {
    // Majors are breaking by definition, so "newer than the majors I know"
    // must not read as "carries everything I know" - a `list@3.0` could close
    // its union around a different set of arms.
    for (const surface of [
      { method: "host.notifications.list" } as const,
      { method: "host.notifications.feed.subscribe" } as const,
      { method: "host.notifications.subscribe" } as const,
      { method: "host.notifications.cloudFeed.subscribe" } as const,
    ]) {
      for (const version of [
        { major: 3, minor: 0 },
        { major: 3, minor: 9 },
        { major: 99, minor: 99 },
        { major: 0, minor: 0 },
      ]) {
        expect(visibleHostNotificationKinds(surface, version)).toEqual(
          RELEASED_HOST_NOTIFICATION_KINDS,
        );
        expect(hiddenHostNotificationKinds(surface, version)).toEqual([
          "host.operation.finished",
          "browser.human.needed",
          "secret.grant.requested",
          "secret.export.minted",
          "secret.rotated",
          "team.member.removed",
          "team.member.joined",
          "team.policy.unapplied",
          "team.policy.authority_expired",
          "team.installing_admin.gone",
          "team.plan.unlinked",
          "team.pods.full",
          "environment.move.stalled",
          "environment.apply.failed",
          "team.role.changed",
          "team.host.returned",
          "secret.removed",
          "sandbox.notice",
          "notification.hooks.removed",
          "feedback.drafted",
          "access.readonly.retired",
          "collab.invited",
          "collab.role.changed",
          "collab.revoked",
          "collab.thread.created",
          "collab.comment.added",
          "collab.thread.resolved",
          "collab.thread.deleted",
          "request.opened",
          "a2a.review.decided",
          "a2a.review.pending",
          "task.move.requested",
          "task.move.ended",
          "setup.image.failed",
          "setup.proposal.sent",
          "bot.service",
          "bot.told",
          "connector.approved",
          "connector.request.ended",
          "team.computer.claimed",
        ]);
      }
    }
  });

  it("keeps a fully-capable caller's exclusion to the retired kinds", () => {
    const hidden = hiddenHostNotificationKinds(
      { method: "host.notifications.cloudFeed.subscribe" },
      { major: 1, minor: 17 },
    );
    expect([...hidden].sort()).toEqual(
      [...RETIRED_HOST_NOTIFICATION_KINDS].sort(),
    );
  });

  it("covers every kind the entry unions can carry", () => {
    const armKinds = hostNotificationCloudEntrySchemaV217.options.map(
      (option) => option.shape.kind.value,
    );
    expect([...ALL_HOST_NOTIFICATION_KINDS].sort()).toEqual(
      [...armKinds].sort(),
    );
    const releasedArmKinds = hostNotificationEntrySchema.options.map(
      (option) => option.shape.kind.value,
    );
    expect([...RELEASED_HOST_NOTIFICATION_KINDS].sort()).toEqual(
      [...releasedArmKinds].sort(),
    );
  });
});

describe("channel-emission capability", () => {
  it("is declared by every installed stream version and closed for the rest", () => {
    const feed = { method: "host.notifications.feed.subscribe" } as const;
    const legacy = { method: "host.notifications.subscribe" } as const;
    expect(
      streamCarriesChannelEmissionFrame(feed, { major: 1, minor: 0 }),
    ).toBe(true);
    expect(
      streamCarriesChannelEmissionFrame(feed, { major: 1, minor: 1 }),
    ).toBe(true);
    expect(
      streamCarriesChannelEmissionFrame(legacy, { major: 1, minor: 0 }),
    ).toBe(true);
    // Unknown lines, and a unary method that has no frames at all.
    expect(
      streamCarriesChannelEmissionFrame(feed, { major: 2, minor: 0 }),
    ).toBe(false);
    expect(
      streamCarriesChannelEmissionFrame(legacy, { major: 1, minor: 1 }),
    ).toBe(false);
    expect(
      streamCarriesChannelEmissionFrame(
        { method: "host.notifications.list" },
        { major: 2, minor: 1 },
      ),
    ).toBe(false);
  });
});

describe("@2.3 -> @1.0 downgrade", () => {
  it("cannot hand a v1.1.7 caller an arm it has no parser for", () => {
    const result = hostNotificationsListDowngradeV28ToV10.downgradeResponse({
      entries: [AGENT_STOPPED_ENTRY, OPERATION_FINISHED_ENTRY],
      nextCursor: { kind: "chronological", updatedAt: 1, id: "x" },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.entries.map((entry) => entry.id)).toEqual([
      AGENT_STOPPED_ENTRY.id,
    ]);
    expect(
      hostNotificationsListResponseSchemaV10.safeParse(result.value).success,
    ).toBe(true);
  });
});

describe("three-tier presentation", () => {
  const entry = (
    payload: Record<string, unknown>,
    outcome: "completed" | "errored" | "stopped",
  ): HostNotificationEntryV21 =>
    hostNotificationEntrySchemaV21.parse({
      ...OPERATION_FINISHED_ENTRY,
      outcome,
      payload,
    });

  it("tier 2: reads host-composed common fields off an unknown operation", () => {
    expect(
      formatHostNotificationPresentation(
        entry(
          {
            operation: "some.future.operation",
            title: "Cleaned up 4 test boxes",
            message: "All 4 test boxes were released.",
          },
          "completed",
        ),
      ),
    ).toEqual({
      title: "Cleaned up 4 test boxes",
      body: "All 4 test boxes were released.",
    });
  });

  it("tier 3: falls back to generic copy keyed off the durable outcome", () => {
    expect(formatHostNotificationPresentation(entry({}, "completed"))).toEqual({
      title: "Host operation finished",
      body: "Host operation • Done",
    });
    expect(formatHostNotificationPresentation(entry({}, "errored"))).toEqual({
      title: "Host operation failed",
      body: "Host operation • Failed",
    });
    expect(formatHostNotificationPresentation(entry({}, "stopped"))).toEqual({
      title: "Host operation finished",
      body: "Host operation • Stopped",
    });
  });

  it("tier 3: rejects a partial or wrongly-typed common payload", () => {
    for (const payload of [
      { operation: "x", title: "only a title" },
      { operation: "", title: "t", message: "m" },
      { operation: "x", title: "", message: "m" },
      { operation: "x", title: "t", message: 7 },
    ]) {
      expect(parseHostOperationCommonPayload(payload)).toBeNull();
      expect(
        formatHostNotificationPresentation(entry(payload, "errored")).title,
      ).toBe("Host operation failed");
    }
  });

  it("tier 1: no existing known arm may supply copy for a host-wide row", () => {
    // The regression this guards: a first-match-wins tier-1 branch that
    // derived its title from `knownPresentationContext` would render "Task"
    // and a generic body the moment an arm started matching this kind -
    // strictly worse than the tier-2 copy the same row shows today. Every arm
    // that exists is chat-scoped and must decline, so the chain falls through.
    const armPayloads: readonly Record<string, unknown>[] = [
      {
        kind: "chat",
        epicId: "e",
        chatId: "c",
        agentName: "a",
        taskTitle: "t",
        outcome: "completed",
      },
      {
        kind: "epic",
        epicId: "e",
        tuiAgentId: "t",
        agentName: "a",
        taskTitle: "t",
        outcome: "completed",
      },
      {
        kind: "agent_stalled",
        epicId: "e",
        chatId: "c",
        agentId: "a",
        agentName: "a",
        taskTitle: "t",
        reason: "r",
        title: "x",
        outcome: "errored",
      },
      {
        kind: "approval",
        epicId: "e",
        chatId: "c",
        chatTitle: "c",
        taskTitle: "t",
        approvalId: "a",
      },
      {
        kind: "interview",
        epicId: "e",
        chatId: "c",
        chatTitle: "c",
        taskTitle: "t",
        interviewBlockId: "i",
      },
      {
        kind: "workspace_operation_failed",
        epicId: "e",
        chatId: "c",
        chatTitle: "c",
        taskTitle: "t",
        operation: "setup",
        title: "x",
        message: "m",
        outcome: "errored",
      },
    ];
    for (const armPayload of armPayloads) {
      const known = parseKnownHostNotificationPayload(armPayload);
      expect(known).not.toBeNull();
      if (known === null) continue;
      expect(hostOperationKnownCopy(known)).toBeNull();
    }
  });

  it("tier 1 can never render worse than tier 2 for the same payload", () => {
    // A payload that satisfies BOTH the common convention and an existing
    // known arm's shape still renders the host-composed copy.
    //
    // Today this passes because the kind guard keeps tier 1 unreachable; the
    // test above is what pins the branch itself. Kept as the end-to-end
    // statement of the property so it starts covering the live path the
    // moment `payloadKindMatchesNotificationKind` returns an operation arm.
    const hybrid = entry(
      {
        kind: "workspace_operation_failed",
        epicId: "epic-1",
        chatId: "chat-1",
        chatTitle: "Some chat",
        taskTitle: "Some task",
        operation: "worktree.deletion",
        title: "Deleted 3 worktrees",
        message: "All 3 worktrees were removed.",
        outcome: "errored",
      },
      "errored",
    );
    expect(formatHostNotificationPresentation(hybrid)).toEqual({
      title: "Deleted 3 worktrees",
      body: "All 3 worktrees were removed.",
    });
  });

  it("keeps released kinds' copy unchanged", () => {
    expect(
      formatHostNotificationPresentation(
        hostNotificationEntrySchemaV21.parse(AGENT_STOPPED_ENTRY),
      ),
    ).toEqual(
      formatHostNotificationPresentation(
        hostNotificationEntrySchema.parse(AGENT_STOPPED_ENTRY),
      ),
    );
  });
});
