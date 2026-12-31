import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import {
  ALL_HOST_NOTIFICATION_KINDS,
  visibleHostNotificationKinds,
  type HostNotificationKind,
  type HostNotificationsSurface,
} from "@traycer/protocol/host/notifications/contracts";
import { toCanonicalJsonSchema } from "@traycer/protocol/framework/json-schema-fingerprint";

/**
 * Cross-surface conformance: for EVERY registered serving path and EVERY
 * installed version of it, every notification kind is either representable by
 * that version's wire schema or excluded by the central
 * `visibleHostNotificationKinds` projection - never neither, never both.
 *
 * This is the tripwire the `host.operation.finished` cloud-feed bug proved
 * missing. The kind shipped with a complete LOCAL compat ladder on 2026-07-28;
 * the cloud feed shipped two days later pinning the frozen V1 union, and no
 * test tied "kinds the enum knows" to "kinds each read path can carry" - so
 * for a month the relay counted rows into the badge that no client could
 * render. The invariant this file pins is exactly the one that broke:
 *
 *   representable(surface, version, kind) ⇔ visible(surface, version, kind)
 *
 * A kind a version cannot parse must be centrally hidden from it (so the
 * serving side filters rows AND summaries in one place), and a kind a version
 * CAN parse must not be hidden (a silent exclusion is a row the user never
 * sees on a client that could have shown it).
 *
 * Everything below is derived from the registries, not hand-listed:
 * - The set of entry-carrying methods is DETECTED by scanning every
 *   `host.notifications.*` registry contract's wire schemas for entry-kind
 *   literals. A new read path that carries entries joins the matrix or fails
 *   the completeness check - it cannot sit out, which is how the cloud feed
 *   sat out.
 * - The versions per method come from the registry's installed
 *   (major, minor) set, so a new minor is exercised the moment it is
 *   registered.
 * - The kinds come from `ALL_HOST_NOTIFICATION_KINDS`, and a fixture-coverage
 *   check makes a new kind fail here until it gets a representative entry.
 */

// ---- representative entries, one per kind ------------------------------- //

const ENTRY_BASE = {
  id: "conformance-entry-1",
  updatedAt: 1_700_000_000_000,
  readAt: null,
  sourceRef: "conformance-source",
  epicId: "epic-1",
  chatId: "chat-1",
};

/** Minimal VALID entry per kind on the widest union. Arm-specific fields
 * (outcome nullability, resolvedAt, strict payloads) matter: an invalid
 * fixture would read as "not representable" and corrupt the matrix. */
const REPRESENTATIVE_ENTRIES: Readonly<
  Record<HostNotificationKind, Record<string, unknown>>
> = {
  "access.readonly.retired": {
    ...ENTRY_BASE,
    kind: "access.readonly.retired",
    severity: "info",
    outcome: "completed",
    payload: {
      kind: "readonly_access_retired",
      scope: "task",
      taskId: "task-1",
      taskTitle: "Design review",
    },
  },
  "agent.stopped": {
    ...ENTRY_BASE,
    kind: "agent.stopped",
    severity: "done",
    outcome: "completed",
    payload: { outcome: "completed" },
  },
  "agent.stalled": {
    ...ENTRY_BASE,
    kind: "agent.stalled",
    severity: "failure",
    outcome: "errored",
    payload: {},
  },
  "workspace.operation.failed": {
    ...ENTRY_BASE,
    kind: "workspace.operation.failed",
    severity: "failure",
    outcome: "errored",
    payload: {},
  },
  "approval.requested": {
    ...ENTRY_BASE,
    kind: "approval.requested",
    severity: "needs_action",
    outcome: null,
    resolvedAt: null,
    payload: {},
  },
  "interview.requested": {
    ...ENTRY_BASE,
    kind: "interview.requested",
    severity: "needs_action",
    outcome: null,
    resolvedAt: null,
    payload: {},
  },
  "browser.human.needed": {
    ...ENTRY_BASE,
    kind: "browser.human.needed",
    severity: "needs_action",
    outcome: null,
    resolvedAt: null,
    payload: { sessionId: "session-1", tabId: "tab-1", reason: "Sign in" },
  },
  "secret.grant.requested": {
    ...ENTRY_BASE,
    kind: "secret.grant.requested",
    severity: "needs_action",
    outcome: null,
    resolvedAt: null,
    payload: { requestId: "request-1", hostId: "host-1" },
  },
  "secret.export.minted": {
    ...ENTRY_BASE,
    kind: "secret.export.minted",
    severity: "info",
    outcome: "completed",
    payload: { secretName: "deploy-key", hostId: "host-1" },
  },
  "secret.rotated": {
    ...ENTRY_BASE,
    kind: "secret.rotated",
    severity: "done",
    outcome: "completed",
    payload: {
      kind: "secret_rotated",
      secretName: "deploy-key",
      secretId: "secret-1",
      environmentId: "env-1",
      rotationId: "rotation-1",
      state: "enforced",
      evidence: [],
    },
  },
  "team.member.removed": {
    ...ENTRY_BASE,
    kind: "team.member.removed",
    severity: "info",
    outcome: "completed",
    payload: {
      kind: "team_member_removed",
      environmentId: "env-1",
      teamName: "Acme",
      memberName: "Sam",
      hosts: [],
    },
  },
  "team.member.joined": {
    ...ENTRY_BASE,
    kind: "team.member.joined",
    severity: "info",
    outcome: "completed",
    payload: {
      kind: "team_member_joined",
      environmentId: "env-1",
      teamName: "Acme",
      memberName: "Sam",
      toNewcomer: false,
    },
  },
  "team.policy.unapplied": {
    ...ENTRY_BASE,
    kind: "team.policy.unapplied",
    severity: "info",
    outcome: "completed",
    payload: {
      kind: "team_policy_unapplied",
      environmentId: "env-1",
      teamName: "Acme",
      policyVersion: 3,
    },
  },
  "team.policy.authority_expired": {
    ...ENTRY_BASE,
    kind: "team.policy.authority_expired",
    severity: "info",
    outcome: "completed",
    payload: {
      kind: "team_policy_authority_expired",
      environmentId: "env-1",
      teamName: "Acme",
      hostId: "host-1",
      hostName: "Build host",
    },
  },
  "team.installing_admin.gone": {
    ...ENTRY_BASE,
    kind: "team.installing_admin.gone",
    severity: "info",
    outcome: "completed",
    payload: {
      kind: "team_installing_admin_gone",
      environmentId: "env-1",
      teamName: "Acme",
      adminName: "Sam",
      reason: "left",
    },
  },
  "team.plan.unlinked": {
    ...ENTRY_BASE,
    kind: "team.plan.unlinked",
    severity: "info",
    outcome: "completed",
    payload: {
      kind: "team_plan_unlinked",
      environmentId: "env-1",
      teamName: "Acme",
    },
  },
  "team.pods.full": {
    ...ENTRY_BASE,
    kind: "team.pods.full",
    severity: "info",
    outcome: "completed",
    payload: {
      kind: "team_pods_full",
      environmentId: "env-1",
      teamName: "Acme",
      podCount: 4,
    },
  },
  "environment.move.stalled": {
    ...ENTRY_BASE,
    kind: "environment.move.stalled",
    severity: "failure",
    outcome: "errored",
    payload: {
      kind: "environment_move_stalled",
      environmentId: "env-1",
      hostId: "host-1",
      hostName: "MacBook Pro",
      remaining: 3,
      reason: "upload_timed_out",
    },
  },
  "environment.apply.failed": {
    ...ENTRY_BASE,
    kind: "environment.apply.failed",
    severity: "failure",
    outcome: "errored",
    payload: {
      kind: "environment_apply_failed",
      environmentId: "env-1",
      hostId: "host-1",
      hostName: "dev-box",
      itemKey: "PATH",
      reason: "native_write_failed",
    },
  },
  "team.role.changed": {
    ...ENTRY_BASE,
    kind: "team.role.changed",
    severity: "info",
    outcome: "completed",
    payload: {
      kind: "team_role_changed",
      environmentId: "env-1",
      teamName: "Acme",
      from: "viewer",
      to: "editor",
    },
  },
  "team.host.returned": {
    ...ENTRY_BASE,
    kind: "team.host.returned",
    severity: "info",
    outcome: "completed",
    payload: {
      kind: "team_host_returned",
      environmentId: "env-1",
      teamName: "Acme",
      hostName: "MacBook Pro",
    },
  },
  "secret.removed": {
    ...ENTRY_BASE,
    kind: "secret.removed",
    severity: "info",
    outcome: "completed",
    payload: {
      kind: "secret_removed",
      environmentId: "env-1",
      secretName: "STRIPE_KEY",
      outcome: "destroyed",
    },
  },
  "sandbox.notice": {
    ...ENTRY_BASE,
    kind: "sandbox.notice",
    epicId: null,
    chatId: null,
    severity: "info",
    outcome: "completed",
    payload: {
      kind: "sandbox_notice",
      sandboxId: "sandbox-1",
      sandboxName: "build box",
      notice: { kind: "resting_destroyed" },
    },
  },
  "notification.hooks.removed": {
    ...ENTRY_BASE,
    kind: "notification.hooks.removed",
    epicId: null,
    chatId: null,
    severity: "info",
    outcome: "completed",
    payload: {
      kind: "notification_hooks_removed",
      hostId: "host-1",
      hostName: "Work laptop",
      count: 2,
    },
  },
  "feedback.drafted": {
    ...ENTRY_BASE,
    kind: "feedback.drafted",
    severity: "needs_action",
    outcome: null,
    resolvedAt: null,
    payload: {
      kind: "feedback_draft",
      epicId: "epic-1",
      chatId: "chat-1",
      chatTitle: "Chat",
      taskTitle: "Task",
      blockId: "block-1",
    },
  },
  "request.opened": {
    ...ENTRY_BASE,
    kind: "request.opened",
    severity: "needs_action",
    outcome: null,
    resolvedAt: null,
    payload: {
      kind: "agent_request",
      epicId: "epic-1",
      chatId: "chat-1",
      chatTitle: "Chat",
      taskTitle: "Task",
      requestId: "request-1",
      requestKind: "permission",
    },
  },
  "bot.service": {
    ...ENTRY_BASE,
    kind: "bot.service",
    severity: "needs_action",
    outcome: null,
    resolvedAt: null,
    payload: {
      kind: "bot_service",
      epicId: "epic-1",
      chatId: "chat-1",
      chatTitle: "Chat",
      taskTitle: "Task",
      service: "slack",
      cause: "credits",
      account: null,
    },
  },
  "host.operation.finished": {
    ...ENTRY_BASE,
    kind: "host.operation.finished",
    epicId: null,
    chatId: null,
    severity: "done",
    outcome: "completed",
    payload: { title: "Deleted a worktree", message: "Removed cleanly." },
  },
  "collab.invited": {
    ...ENTRY_BASE,
    kind: "collab.invited",
    chatId: null,
    severity: "needs_action",
    outcome: "completed",
    payload: {
      kind: "collab_invited",
      epicId: "epic-1",
      actorName: "Alice",
    },
  },
  "collab.role.changed": {
    ...ENTRY_BASE,
    kind: "collab.role.changed",
    chatId: null,
    severity: "info",
    outcome: "completed",
    payload: {
      kind: "collab_role_changed",
      epicId: "epic-1",
      actorName: "Alice",
      newRole: "editor",
    },
  },
  "collab.revoked": {
    ...ENTRY_BASE,
    kind: "collab.revoked",
    chatId: null,
    severity: "info",
    outcome: "completed",
    payload: {
      kind: "collab_revoked",
      epicId: "epic-1",
      actorName: "Alice",
    },
  },
  "collab.thread.created": {
    ...ENTRY_BASE,
    kind: "collab.thread.created",
    chatId: null,
    severity: "info",
    outcome: "completed",
    payload: {
      kind: "collab_thread_created",
      epicId: "epic-1",
      artifactType: "spec",
      artifactId: "artifact-1",
      threadId: "thread-1",
      actorName: "Alice",
    },
  },
  "collab.comment.added": {
    ...ENTRY_BASE,
    kind: "collab.comment.added",
    chatId: null,
    severity: "info",
    outcome: "completed",
    payload: {
      kind: "collab_comment_added",
      epicId: "epic-1",
      artifactType: "spec",
      artifactId: "artifact-1",
      threadId: "thread-1",
      actorName: "Alice",
    },
  },
  "collab.thread.resolved": {
    ...ENTRY_BASE,
    kind: "collab.thread.resolved",
    chatId: null,
    severity: "info",
    outcome: "completed",
    payload: {
      kind: "collab_thread_resolved",
      epicId: "epic-1",
      artifactType: "spec",
      artifactId: "artifact-1",
      threadId: "thread-1",
      actorName: "Alice",
    },
  },
  "collab.thread.deleted": {
    ...ENTRY_BASE,
    kind: "collab.thread.deleted",
    chatId: null,
    severity: "info",
    outcome: "completed",
    payload: {
      kind: "collab_thread_deleted",
      epicId: "epic-1",
      artifactType: "spec",
      artifactId: "artifact-1",
      threadId: "thread-1",
      actorName: "Alice",
    },
  },
  "a2a.review.decided": {
    ...ENTRY_BASE,
    kind: "a2a.review.decided",
    severity: "info",
    outcome: "completed",
    payload: {
      kind: "a2a_review_decided",
      reviewId: "review-1",
      decision: "approved",
      epicId: "epic-1",
      chatId: "chat-1",
      hostId: "host-1",
      surface: "chat",
    },
  },
  "a2a.review.pending": {
    ...ENTRY_BASE,
    kind: "a2a.review.pending",
    chatId: null,
    severity: "needs_action",
    outcome: "completed",
    payload: {
      kind: "a2a_review_pending",
      environmentId: "environment-1",
      pendingCount: 2,
      revision: 1,
    },
  },
  "task.move.requested": {
    ...ENTRY_BASE,
    kind: "task.move.requested",
    chatId: null,
    severity: "needs_action",
    outcome: "completed",
    payload: {
      kind: "task_move_requested",
      moveId: "6f1c2a4e-8d3b-4c5a-9e7f-0a1b2c3d4e5f",
    },
  },
  "task.move.ended": {
    ...ENTRY_BASE,
    kind: "task.move.ended",
    chatId: null,
    severity: "info",
    outcome: "completed",
    payload: {
      kind: "task_move_ended",
      to: "team",
      endReason: "moved",
      readerLostAccess: false,
    },
  },
  "setup.image.failed": {
    ...ENTRY_BASE,
    kind: "setup.image.failed",
    severity: "failure",
    outcome: "errored",
    payload: {
      kind: "setup_image_failed",
      environmentId: "environment-1",
      os: "linux",
      versionNumber: 4,
      origin: {
        epicId: "epic-1",
        chatId: "chat-1",
        hostId: "host-1",
        surface: "chat",
      },
    },
  },
  "setup.proposal.sent": {
    ...ENTRY_BASE,
    kind: "setup.proposal.sent",
    chatId: null,
    severity: "needs_action",
    outcome: "completed",
    payload: {
      kind: "setup_proposal_sent",
      environmentId: "environment-1",
      versionId: "version-1",
      actorName: "Ada",
      repositories: ["web"],
    },
  },
  "bot.told": {
    ...ENTRY_BASE,
    kind: "bot.told",
    severity: "done",
    outcome: "completed",
    payload: {
      kind: "bot_told",
      epicId: "epic-1",
      chatId: "chat-1",
      messageId: "message-1",
      title: "Incident triage found a cause",
      message: "Carts with a removed coupon reach the summary page.",
    },
  },
  "connector.approved": {
    ...ENTRY_BASE,
    kind: "connector.approved",
    chatId: null,
    severity: "needs_action",
    outcome: "completed",
    payload: {
      kind: "connector_approved",
      environmentId: "environment-1",
      catalogueId: "sentry",
      title: "A Sentry admin approved Acme",
      message: "Sentry",
    },
  },
  "connector.request.ended": {
    ...ENTRY_BASE,
    kind: "connector.request.ended",
    epicId: null,
    chatId: null,
    severity: "done",
    outcome: "completed",
    payload: {
      kind: "connector_request_ended",
      environmentId: "environment-1",
      teamName: "Acme",
      service: "github",
      accountName: "globex",
      outcome: "approved",
    },
  },
  "team.computer.claimed": {
    ...ENTRY_BASE,
    kind: "team.computer.claimed",
    epicId: null,
    chatId: null,
    severity: "info",
    outcome: "completed",
    payload: {
      kind: "team_computer_claimed",
      environmentId: "environment-1",
      teamName: "Acme",
      claimantName: "Robin Lee",
      computerName: "Studio Mac",
    },
  },
};

// ---- per-method wire embedding ------------------------------------------ //

/** How one representative entry rides each method's wire, and which schema
 * of the registered contract validates that shape. The embedding SHAPE is
 * per method; the entry union inside it is whatever the negotiated version's
 * schema says - which is exactly what the matrix probes. */
type ServingPath = {
  readonly registry: "rpc" | "stream";
  readonly embed: (entry: Record<string, unknown>) => unknown;
};

const SERVING_PATHS: Readonly<Record<string, ServingPath>> = {
  "host.notifications.list": {
    registry: "rpc",
    embed: (entry) => ({ entries: [entry], nextCursor: null }),
  },
  "host.notifications.subscribe": {
    registry: "stream",
    embed: (entry) => ({
      kind: "upserted",
      hasBinaryPayload: false,
      entry,
    }),
  },
  "host.notifications.feed.subscribe": {
    registry: "stream",
    embed: (entry) => ({
      kind: "upserted",
      hasBinaryPayload: false,
      entry,
      removedIds: [],
      summary: { unreadCount: 0, attentionCount: 0 },
    }),
  },
  "host.notifications.cloudFeed.subscribe": {
    registry: "stream",
    embed: (entry) => ({
      kind: "snapshot",
      hasBinaryPayload: false,
      connectionState: "connected",
      version: 1,
      rows: [
        {
          entryId: "0195a1f0-0001-7000-8000-00000000000a",
          originHostId: "host-a",
          coalesceKey: "conformance:key",
          entry,
          presentation: { epicTitle: null, chatTitle: null },
        },
      ],
      summary: { totalCount: 1, unreadCount: 0, attentionCount: 0 },
    }),
  },
};

// ---- registry introspection --------------------------------------------- //

type InstalledVersion = {
  readonly major: number;
  readonly minor: number;
  readonly wireSchema: z.ZodType;
};

function installedVersions(
  method: string,
  path: ServingPath,
): InstalledVersion[] {
  const line = (
    path.registry === "rpc" ? hostRpcRegistry : hostStreamRpcRegistry
  )[method as never] as Record<
    string,
    { versions: Record<string, { contract: unknown }> }
  >;
  const versions: InstalledVersion[] = [];
  for (const [majorKey, majorLine] of Object.entries(line)) {
    const major = Number(majorKey);
    if (!Number.isInteger(major)) continue; // skips `degrade`
    for (const [minorKey, entry] of Object.entries(majorLine.versions)) {
      const contract = entry.contract as {
        responseSchema?: z.ZodType;
        serverFrameSchema?: z.ZodType;
      };
      const wireSchema =
        path.registry === "rpc"
          ? contract.responseSchema
          : contract.serverFrameSchema;
      if (wireSchema === undefined) {
        throw new Error(`no wire schema on ${method}@${major}.${minorKey}`);
      }
      versions.push({ major, minor: Number(minorKey), wireSchema });
    }
  }
  return versions;
}

/** A contract carries notification entries iff its wire schemas mention an
 * entry-kind literal. Dump-based on purpose: it inspects what is actually on
 * the wire, so a new method cannot opt out by simply not being hand-listed. */
function carriesNotificationEntries(contract: unknown): boolean {
  const schemas = Object.entries(contract as Record<string, unknown>).filter(
    ([, value]) => value instanceof z.ZodType,
  );
  return schemas.some(([, schema]) => {
    const dump = JSON.stringify(
      toCanonicalJsonSchema(schema as z.ZodType, { unrepresentable: "any" }),
    );
    return ALL_HOST_NOTIFICATION_KINDS.some((kind) =>
      dump.includes(`"${kind}"`),
    );
  });
}

function detectedEntryCarryingMethods(): string[] {
  const methods: string[] = [];
  for (const [registryName, registry] of [
    ["rpc", hostRpcRegistry],
    ["stream", hostStreamRpcRegistry],
  ] as const) {
    for (const [method, line] of Object.entries(registry)) {
      if (!method.startsWith("host.notifications.")) continue;
      const carries = Object.entries(
        line as Record<
          string,
          { versions?: Record<string, { contract: unknown }> }
        >,
      ).some(
        ([majorKey, majorLine]) =>
          Number.isInteger(Number(majorKey)) &&
          Object.values(majorLine.versions ?? {}).some((entry) =>
            carriesNotificationEntries(entry.contract),
          ),
      );
      if (carries) methods.push(`${registryName}:${method}`);
    }
  }
  return methods.sort();
}

// ---- the conformance matrix --------------------------------------------- //

describe("notification kind ↔ surface conformance", () => {
  it("has a representative entry for every kind the enum knows", () => {
    expect(Object.keys(REPRESENTATIVE_ENTRIES).sort()).toEqual(
      [...ALL_HOST_NOTIFICATION_KINDS].sort(),
    );
  });

  it("covers exactly the entry-carrying methods the registries actually serve", () => {
    // Detected from the wire schemas, not hand-listed. A new
    // `host.notifications.*` method that carries entries fails here until it
    // gets an embedding above AND a `HostNotificationsSurface` arm - the two
    // things the cloud feed shipped without.
    const expected = Object.entries(SERVING_PATHS)
      .map(([method, path]) => `${path.registry}:${method}`)
      .sort();
    expect(detectedEntryCarryingMethods()).toEqual(expected);
  });

  it("every kind is representable exactly where the central projection says it is visible", () => {
    for (const [method, path] of Object.entries(SERVING_PATHS)) {
      const surface = { method } as HostNotificationsSurface;
      for (const { major, minor, wireSchema } of installedVersions(
        method,
        path,
      )) {
        const visible = visibleHostNotificationKinds(surface, {
          major,
          minor,
        });
        for (const kind of ALL_HOST_NOTIFICATION_KINDS) {
          const candidate = path.embed(REPRESENTATIVE_ENTRIES[kind]);
          const representable = wireSchema.safeParse(candidate).success;
          // The one line the cloud-feed bug would have tripped:
          // `cloudFeed.subscribe@1.0` could not represent
          // `host.operation.finished`, but nothing hid the kind from that
          // surface, so it was counted, then silently dropped.
          expect
            .soft(
              representable,
              `${method}@${major}.${minor} kind=${kind}: representable=${representable} but centrally visible=${visible.includes(kind)}`,
            )
            .toBe(visible.includes(kind));
        }
      }
    }
  });
});
