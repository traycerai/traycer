/** Host-local notification contracts.
 *
 * `host.notifications.list@1.0` and `host.notifications.subscribe@1.0`
 * shipped in host v1.1.7 and are frozen below. The partitioned feed is a
 * breaking projection cutover: unary list rides a bridged v2 major, while the
 * stream uses the successor method `host.notifications.feed.subscribe@1.0`
 * because the stream framework deliberately has no cross-major bridges.
 */
import { z } from "zod";
import {
  defineDowngradePath,
  defineRpcContract,
  defineUpgradePath,
} from "@traycer/protocol/framework/index";
import { defineStreamRpcContract } from "@traycer/protocol/framework/versioned-stream-rpc";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

const textFrameFields = {
  hasBinaryPayload: lazySchema(() => z.literal(false)),
} as const;

export const HOST_NOTIFICATIONS_INDICATOR_BATCH_CAP = 500;

export const hostNotificationFilterSchemaV10 = lazySchema(() =>
  z.enum(["all", "unread"]),
);
export type HostNotificationFilterV10 = z.infer<
  typeof hostNotificationFilterSchemaV10
>;

/**
 * Every notification kind this build knows, released and unreleased alike.
 *
 * NOT a wire schema - no contract references it. It is the closed TypeScript
 * vocabulary shared by the host's persistence/enrichment layers and the
 * payload/presentation parsers, which is why adding a kind here is safe while
 * adding an arm to a released ENTRY union is not (see
 * `hostNotificationEntrySchema` below).
 */
export const hostNotificationKindSchema = lazySchema(() =>
  z.enum([
    "agent.stopped",
    "agent.stalled",
    "workspace.operation.failed",
    "approval.requested",
    "interview.requested",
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
    "access.readonly.retired",
    "team.host.returned",
    "secret.removed",
    "sandbox.notice",
    "notification.hooks.removed",
    "feedback.drafted",
    "request.opened",
    "collab.invited",
    "collab.role.changed",
    "collab.revoked",
    "collab.thread.created",
    "collab.comment.added",
    "collab.thread.resolved",
    "collab.thread.deleted",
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
    "environment.join.requested",
    "environment.join.answered",
  ]),
);
export type HostNotificationKind = z.infer<typeof hostNotificationKindSchema>;

export const hostNotificationOutcomeSchema = lazySchema(() =>
  z.enum(["completed", "stopped", "errored"]),
);
export type HostNotificationOutcome = z.infer<
  typeof hostNotificationOutcomeSchema
>;

export const hostNotificationSeveritySchema = lazySchema(() =>
  z.enum(["info", "needs_action", "failure", "done"]),
);
export type HostNotificationSeverity = z.infer<
  typeof hostNotificationSeveritySchema
>;

export const hostNotificationChannelIdSchema = lazySchema(() =>
  z.enum(["renderer", "email"]),
);
export type HostNotificationChannelId = z.infer<
  typeof hostNotificationChannelIdSchema
>;

export const hostNotificationPayloadSchema = lazySchema(() =>
  z.record(z.string(), z.unknown()),
);
export type HostNotificationPayload = z.infer<
  typeof hostNotificationPayloadSchema
>;

export const hostNotificationAgentStoppedPayloadSchema = lazySchema(() =>
  z
    .object({
      outcome: hostNotificationOutcomeSchema,
      code: z.string().optional(),
      message: z.string().optional(),
    })
    .catchall(z.unknown()),
);
export type HostNotificationAgentStoppedPayload = z.infer<
  typeof hostNotificationAgentStoppedPayloadSchema
>;

const hostNotificationEntryBaseFields = {
  id: lazySchema(() => z.string()),
  updatedAt: lazySchema(() => z.number().int().nonnegative()),
  readAt: lazySchema(() => z.number().int().nonnegative().nullable()),
  sourceRef: lazySchema(() => z.string().nullable()),
  severity: hostNotificationSeveritySchema,
  /**
   * The entity this notification addresses, sourced from the row's durable
   * columns - NOT from the payload. This is the single contract for
   * presence matching, indicator invalidation, and focus consumption: a row
   * whose payload fails the semantic parse still addresses its entity, and
   * a payload cannot claim an entity its row does not have.
   */
  epicId: lazySchema(() => z.string().min(1).nullable()),
  chatId: lazySchema(() => z.string().min(1).nullable()),
} as const;

/**
 * The five arms host v1.1.7 shipped. Held as a shared tuple so the released
 * union below and the successor union that adds `host.operation.finished`
 * are literally the same objects for these arms - a released client and a
 * `@2.1`/`@1.1` client can never disagree about an arm they both know.
 *
 * FROZEN. Editing an arm here edits every released contract that carries it.
 */
const releasedHostNotificationEntryArms = [
  lazySchema(() =>
    z.object({
      ...hostNotificationEntryBaseFields,
      kind: z.literal("agent.stopped"),
      outcome: hostNotificationOutcomeSchema,
      payload: hostNotificationAgentStoppedPayloadSchema,
    }),
  ),
  lazySchema(() =>
    z.object({
      ...hostNotificationEntryBaseFields,
      kind: z.literal("agent.stalled"),
      outcome: z.literal("errored"),
      payload: hostNotificationPayloadSchema,
    }),
  ),
  lazySchema(() =>
    z.object({
      ...hostNotificationEntryBaseFields,
      kind: z.literal("workspace.operation.failed"),
      outcome: z.literal("errored"),
      payload: hostNotificationPayloadSchema,
    }),
  ),
  lazySchema(() =>
    z.object({
      ...hostNotificationEntryBaseFields,
      kind: z.literal("approval.requested"),
      outcome: z.null(),
      resolvedAt: z.number().int().nonnegative().nullable(),
      payload: hostNotificationPayloadSchema,
    }),
  ),
  lazySchema(() =>
    z.object({
      ...hostNotificationEntryBaseFields,
      kind: z.literal("interview.requested"),
      outcome: z.null(),
      resolvedAt: z.number().int().nonnegative().nullable(),
      payload: hostNotificationPayloadSchema,
    }),
  ),
] as const;

/**
 * The RELEASED entry union, shared verbatim by list `@1.0`, list `@2.0`,
 * legacy subscribe `@1.0`, and feed subscribe `@1.0`.
 *
 * This union is CLOSED and frozen. Zod's within-minor downgrade strips
 * unknown *fields*; it cannot strip an unknown *arm*, so one new-kind row
 * reaching a released parser is a hard failure, not a cosmetic one: the unary
 * handler re-parses its downgraded result against the caller's contract and
 * returns 500, and the GUI feed treats a failed frame parse as connection
 * corruption and reconnects into a snapshot that replays the same row.
 * Adding an arm therefore requires a new contract version plus a host-side
 * projection that keeps the arm out of every older version's rows, summaries,
 * cursors, and frames - never a post-query filter.
 */
export const hostNotificationEntrySchema = lazySchema(() =>
  z.discriminatedUnion("kind", releasedHostNotificationEntryArms),
);
export type HostNotificationEntry = z.infer<typeof hostNotificationEntrySchema>;

/**
 * Terminal completion of one host-owned operation, addressed to the user
 * rather than to an epic/chat entity.
 *
 * Deliberately minimal, because it is frozen the day it ships: base fields, an
 * open `outcome`, and the same open payload record every other arm uses. No
 * operation names, structured details, actions, destinations, progress states,
 * `resolvedAt`, or per-operation preferences live here - operation-specific
 * data belongs in the additive payload tier (see `payloads.ts`), which is what
 * lets a future operation ship without another outer-kind bump.
 *
 * Producers use `done`/`completed` or `failure`/`errored`; blocked-on-input
 * stays in the approval/interview domains. Existing released
 * `workspace.operation.failed` producers stay on that frozen chat-scoped kind;
 * every NEW operation-completion producer - including new failure producers -
 * uses this one, so the two generic-looking kinds never become arbitrary
 * alternatives.
 */
const hostOperationFinishedEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("host.operation.finished"),
    outcome: hostNotificationOutcomeSchema,
    payload: hostNotificationPayloadSchema,
  }),
);

/** Released arms plus `host.operation.finished`; list `@2.1` / feed `@1.1`. */
export const hostNotificationEntrySchemaV21 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...releasedHostNotificationEntryArms,
    hostOperationFinishedEntryArm,
  ]),
);
export type HostNotificationEntryV21 = z.infer<
  typeof hostNotificationEntrySchemaV21
>;

/**
 * An agent's browser session hit a step only a person can complete - a login
 * wall, CAPTCHA, MFA challenge, or payment confirmation. The session parks
 * instead of failing, this row deep-links to its tile, and the agent resumes
 * once the human is done.
 *
 * Shaped exactly like the released `needs_action` arms (`outcome: null` plus a
 * `resolvedAt` lifecycle) so the host transport's generic prompt branch already
 * carries it and resuming resolves it - no arm-specific projection anywhere.
 */
const browserHumanNeededEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("browser.human.needed"),
    outcome: z.null(),
    resolvedAt: z.number().int().nonnegative().nullable(),
    payload: hostNotificationPayloadSchema,
  }),
);

/**
 * `@2.1`'s arms plus `browser.human.needed`; list `@2.2` / feed `@1.2` /
 * cloudFeed `@1.1`.
 *
 * A NEW minor rather than a widening of `@2.1`/`@1.1`, because those two lines
 * have shipped: a released client strict-decodes the frame, and zod's
 * within-minor downgrade strips unknown FIELDS but cannot strip an unknown ARM.
 */
export const hostNotificationEntrySchemaV22 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...releasedHostNotificationEntryArms,
    hostOperationFinishedEntryArm,
    browserHumanNeededEntryArm,
  ]),
);
export type HostNotificationEntryV22 = z.infer<
  typeof hostNotificationEntrySchemaV22
>;

/** `secret.grant.requested`: The server no longer writes this kind; readers drop it. */
const secretGrantRequestedEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("secret.grant.requested"),
    outcome: z.null(),
    resolvedAt: z.number().int().nonnegative().nullable(),
    payload: hostNotificationPayloadSchema,
  }),
);

/** `secret.export.minted`: The server no longer writes this kind; readers drop it. */
const secretExportMintedEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("secret.export.minted"),
    outcome: z.literal("completed"),
    payload: hostNotificationPayloadSchema,
  }),
);

/** `secret.rotated`: The server no longer writes this kind; readers drop it. */
const secretRotatedEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("secret.rotated"),
    outcome: z.enum(["completed", "errored"]),
    payload: hostNotificationPayloadSchema,
  }),
);

/** The seven team kinds below: The server no longer writes this kind; readers drop it. */
const teamMemberRemovedEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("team.member.removed"),
    outcome: z.literal("completed"),
    payload: hostNotificationPayloadSchema,
  }),
);

const teamMemberJoinedEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("team.member.joined"),
    outcome: z.literal("completed"),
    payload: hostNotificationPayloadSchema,
  }),
);

const teamPolicyUnappliedEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("team.policy.unapplied"),
    outcome: z.literal("completed"),
    payload: hostNotificationPayloadSchema,
  }),
);

const teamPolicyAuthorityExpiredEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("team.policy.authority_expired"),
    outcome: z.literal("completed"),
    payload: hostNotificationPayloadSchema,
  }),
);

const teamInstallingAdminGoneEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("team.installing_admin.gone"),
    outcome: z.literal("completed"),
    payload: hostNotificationPayloadSchema,
  }),
);

const teamPlanUnlinkedEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("team.plan.unlinked"),
    outcome: z.literal("completed"),
    payload: hostNotificationPayloadSchema,
  }),
);

const teamPodsFullEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("team.pods.full"),
    outcome: z.literal("completed"),
    payload: hostNotificationPayloadSchema,
  }),
);

/**
 * `@2.2`'s arms plus `secret.grant.requested`, `secret.export.minted`,
 * `secret.rotated` and the seven team kinds; list `@2.3` / feed `@1.4` /
 * cloudFeed `@1.3`.
 *
 * A NEW minor on all three surfaces, for the reason `@2.2` was one: list
 * `@2.2`, feed `@1.2` and `@1.3`, and cloudFeed `@1.1` and `@1.2` have all
 * shipped (`host-v1.5.1`), and a released client cannot absorb an unknown ARM.
 */
export const hostNotificationEntrySchemaV23 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...releasedHostNotificationEntryArms,
    hostOperationFinishedEntryArm,
    browserHumanNeededEntryArm,
    secretGrantRequestedEntryArm,
    secretExportMintedEntryArm,
    secretRotatedEntryArm,
    teamMemberRemovedEntryArm,
    teamMemberJoinedEntryArm,
    teamPolicyUnappliedEntryArm,
    teamPolicyAuthorityExpiredEntryArm,
    teamInstallingAdminGoneEntryArm,
    teamPlanUnlinkedEntryArm,
    teamPodsFullEntryArm,
  ]),
);
export type HostNotificationEntryV23 = z.infer<
  typeof hostNotificationEntrySchemaV23
>;

/**
 * The environments redesign's kinds: `environment.move.stalled`,
 * `environment.apply.failed`, `team.role.changed`, `team.host.returned` and
 * `secret.removed`. The server no longer writes these kinds and readers drop
 * them, except `team.role.changed` — a named exception of the center's, which
 * is written and shown; see its payload schema.
 */
const environmentMoveStalledEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("environment.move.stalled"),
    outcome: z.literal("errored"),
    payload: hostNotificationPayloadSchema,
  }),
);

const environmentApplyFailedEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("environment.apply.failed"),
    resolvedAt: z.number().int().nonnegative().nullable().optional(),
    outcome: z.literal("errored"),
    payload: hostNotificationPayloadSchema,
  }),
);

const teamRoleChangedEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("team.role.changed"),
    outcome: z.literal("completed"),
    payload: hostNotificationPayloadSchema,
  }),
);

const teamHostReturnedEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("team.host.returned"),
    outcome: z.literal("completed"),
    payload: hostNotificationPayloadSchema,
  }),
);

const secretRemovedEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("secret.removed"),
    outcome: z.literal("completed"),
    payload: hostNotificationPayloadSchema,
  }),
);

/**
 * `@2.3`'s arms plus the five environments-redesign kinds; list `@2.4` / feed
 * `@1.6` / cloudFeed `@1.4`.
 *
 * A NEW minor on all three surfaces: list `@2.3`, feed `@1.4` and `@1.5`, and
 * cloudFeed `@1.3` are on staging hosts, and a GUI that negotiated them
 * cannot absorb an unknown ARM.
 */
export const hostNotificationEntrySchemaV24 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...releasedHostNotificationEntryArms,
    hostOperationFinishedEntryArm,
    browserHumanNeededEntryArm,
    secretGrantRequestedEntryArm,
    secretExportMintedEntryArm,
    secretRotatedEntryArm,
    teamMemberRemovedEntryArm,
    teamMemberJoinedEntryArm,
    teamPolicyUnappliedEntryArm,
    teamPolicyAuthorityExpiredEntryArm,
    teamInstallingAdminGoneEntryArm,
    teamPlanUnlinkedEntryArm,
    teamPodsFullEntryArm,
    environmentMoveStalledEntryArm,
    environmentApplyFailedEntryArm,
    teamRoleChangedEntryArm,
    teamHostReturnedEntryArm,
    secretRemovedEntryArm,
  ]),
);
export type HostNotificationEntryV24 = z.infer<
  typeof hostNotificationEntrySchemaV24
>;

/** `sandbox.notice`: The server no longer writes this kind; readers drop it. */
const sandboxNoticeEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("sandbox.notice"),
    resolvedAt: z.number().int().nonnegative().nullable().optional(),
    outcome: z.literal("completed"),
    payload: hostNotificationPayloadSchema,
  }),
);

/**
 * `@2.4`'s arms plus `sandbox.notice`; cloudFeed `@1.5`.
 *
 * Cloud feed only: the control plane wrote these rows into the cloud store,
 * and no host's origin store ever holds one, so the list and the local feed
 * keep their `@2.4` / `@1.6` unions. A NEW minor because cloudFeed `@1.4` is
 * on staging desktops, and their row parser rejects an unknown arm.
 */
export const hostNotificationEntrySchemaV25 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...releasedHostNotificationEntryArms,
    hostOperationFinishedEntryArm,
    browserHumanNeededEntryArm,
    secretGrantRequestedEntryArm,
    secretExportMintedEntryArm,
    secretRotatedEntryArm,
    teamMemberRemovedEntryArm,
    teamMemberJoinedEntryArm,
    teamPolicyUnappliedEntryArm,
    teamPolicyAuthorityExpiredEntryArm,
    teamInstallingAdminGoneEntryArm,
    teamPlanUnlinkedEntryArm,
    teamPodsFullEntryArm,
    environmentMoveStalledEntryArm,
    environmentApplyFailedEntryArm,
    teamRoleChangedEntryArm,
    teamHostReturnedEntryArm,
    secretRemovedEntryArm,
    sandboxNoticeEntryArm,
  ]),
);
export type HostNotificationEntryV25 = z.infer<
  typeof hostNotificationEntrySchemaV25
>;

/**
 * `notification.hooks.removed`: The server no longer writes this kind; readers
 * drop it. Removal notices contain no removed configuration or hook identities.
 */
const notificationHooksRemovedEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("notification.hooks.removed"),
    outcome: z.literal("completed"),
    payload: hostNotificationPayloadSchema,
  }),
);

/**
 * Origin-store entries for list @2.5 and feed @1.7. Sandbox notices remain
 * cloud-only.
 */
export const hostNotificationEntrySchemaV26 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...hostNotificationEntrySchemaV24.options,
    notificationHooksRemovedEntryArm,
  ]),
);
export type HostNotificationEntryV26 = z.infer<
  typeof hostNotificationEntrySchemaV26
>;

/** Latest cloud entry union, also accepting control-plane sandbox notices. */
export const hostNotificationCloudEntrySchemaV26 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...hostNotificationEntrySchemaV25.options,
    notificationHooksRemovedEntryArm,
  ]),
);
export type HostNotificationCloudEntryV26 = z.infer<
  typeof hostNotificationCloudEntrySchemaV26
>;

/**
 * An agent drafted feedback about Traycer (`traycer_draft_feedback`) and it
 * waits for the user to send or skip it. Nothing leaves the machine until the
 * user presses Send on the draft's card; Send and Skip both resolve this row.
 *
 * Shaped exactly like the released `needs_action` arms (`outcome: null` plus a
 * `resolvedAt` lifecycle), as `interview.requested` is: the generic prompt
 * branch already carries it, and the decision resolves it by `sourceRef` (the
 * draft's block id).
 */
const feedbackDraftedEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("feedback.drafted"),
    outcome: z.null(),
    resolvedAt: z.number().int().nonnegative().nullable(),
    payload: hostNotificationPayloadSchema,
  }),
);

/**
 * `@2.5`'s arms plus `feedback.drafted`; list `@2.6` / feed `@1.8`. A NEW minor
 * because list `@2.5` and feed `@1.7` are on staging hosts, and a GUI that
 * negotiated them cannot absorb an unknown arm.
 */
export const hostNotificationEntrySchemaV27 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...hostNotificationEntrySchemaV26.options,
    feedbackDraftedEntryArm,
  ]),
);
export type HostNotificationEntryV27 = z.infer<
  typeof hostNotificationEntrySchemaV27
>;

/** Latest cloud entry union: cloudFeed `@1.6`'s arms plus `feedback.drafted`;
 * cloudFeed `@1.7`. */
export const hostNotificationCloudEntrySchemaV27 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...hostNotificationCloudEntrySchemaV26.options,
    feedbackDraftedEntryArm,
  ]),
);
export type HostNotificationCloudEntryV27 = z.infer<
  typeof hostNotificationCloudEntrySchemaV27
>;

const readonlyAccessRetiredEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("access.readonly.retired"),
    outcome: z.literal("completed"),
    payload: hostNotificationPayloadSchema,
  }),
);

/** CloudFeed @1.8 adds notices for retired read-only grants and seats. */
export const hostNotificationCloudEntrySchemaV28 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...hostNotificationCloudEntrySchemaV27.options,
    readonlyAccessRetiredEntryArm,
  ]),
);
export type HostNotificationCloudEntryV28 = z.infer<
  typeof hostNotificationCloudEntrySchemaV28
>;

const collabInvitedEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("collab.invited"),
    outcome: z.literal("completed"),
    payload: hostNotificationPayloadSchema,
  }),
);

const collabRoleChangedEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("collab.role.changed"),
    outcome: z.literal("completed"),
    payload: hostNotificationPayloadSchema,
  }),
);

const collabRevokedEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("collab.revoked"),
    outcome: z.literal("completed"),
    payload: hostNotificationPayloadSchema,
  }),
);

const collabThreadCreatedEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("collab.thread.created"),
    outcome: z.literal("completed"),
    payload: hostNotificationPayloadSchema,
  }),
);

const collabCommentAddedEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("collab.comment.added"),
    outcome: z.literal("completed"),
    payload: hostNotificationPayloadSchema,
  }),
);

const collabThreadResolvedEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("collab.thread.resolved"),
    outcome: z.literal("completed"),
    payload: hostNotificationPayloadSchema,
  }),
);

const collabThreadDeletedEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("collab.thread.deleted"),
    outcome: z.literal("completed"),
    payload: hostNotificationPayloadSchema,
  }),
);

/** CloudFeed @1.9 adds collaboration access and comment notification kinds. */
export const hostNotificationCloudEntrySchemaV29 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...hostNotificationCloudEntrySchemaV28.options,
    collabInvitedEntryArm,
    collabRoleChangedEntryArm,
    collabRevokedEntryArm,
    collabThreadCreatedEntryArm,
    collabCommentAddedEntryArm,
    collabThreadResolvedEntryArm,
    collabThreadDeletedEntryArm,
  ]),
);
export type HostNotificationCloudEntryV29 = z.infer<
  typeof hostNotificationCloudEntrySchemaV29
>;

/**
 * An agent opened a request for a person (a question, a permission or a
 * secret) and it waits. One row per request, keyed by its id (`sourceRef`);
 * settling or withdrawing the request resolves it.
 *
 * Shaped exactly like the released `needs_action` arms (`outcome: null` plus a
 * `resolvedAt` lifecycle), as `feedback.drafted` is.
 */
const requestOpenedEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("request.opened"),
    outcome: z.null(),
    resolvedAt: z.number().int().nonnegative().nullable(),
    payload: hostNotificationPayloadSchema,
  }),
);

/**
 * `@2.6`'s arms plus `request.opened`; list `@2.7` / feed `@1.11`. A NEW minor
 * because a GUI that negotiated list `@2.6` or feed `@1.10` cannot absorb an
 * unknown arm.
 */
export const hostNotificationEntrySchemaV28 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...hostNotificationEntrySchemaV27.options,
    requestOpenedEntryArm,
  ]),
);
export type HostNotificationEntryV28 = z.infer<
  typeof hostNotificationEntrySchemaV28
>;

/** CloudFeed `@1.10`: `@1.9`'s arms plus `request.opened`. FROZEN. */
export const hostNotificationCloudEntrySchemaV210 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...hostNotificationCloudEntrySchemaV29.options,
    requestOpenedEntryArm,
  ]),
);
export type HostNotificationCloudEntryV210 = z.infer<
  typeof hostNotificationCloudEntrySchemaV210
>;

/**
 * A team's reviewer decided a message the person's agent sent to that team's
 * bot. Server-written, cloud feed only.
 */
const a2aReviewDecidedEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("a2a.review.decided"),
    outcome: z.literal("completed"),
    payload: hostNotificationPayloadSchema,
  }),
);

/** CloudFeed `@1.11`: `@1.10`'s arms plus `a2a.review.decided`. FROZEN. */
export const hostNotificationCloudEntrySchemaV211 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...hostNotificationCloudEntrySchemaV210.options,
    a2aReviewDecidedEntryArm,
  ]),
);
export type HostNotificationCloudEntryV211 = z.infer<
  typeof hostNotificationCloudEntrySchemaV211
>;

/**
 * How many messages wait for a team's review, told to its Admins.
 * Server-written, cloud feed only. Each change of the count is a new entry
 * under the queue's coalesce key, so the newest supersedes the rest; a born
 * cleared newest hides the group.
 */
const a2aReviewPendingEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("a2a.review.pending"),
    outcome: z.literal("completed"),
    payload: hostNotificationPayloadSchema,
  }),
);

/** CloudFeed `@1.12`: `@1.11`'s arms plus `a2a.review.pending`. FROZEN. */
export const hostNotificationCloudEntrySchemaV212 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...hostNotificationCloudEntrySchemaV211.options,
    a2aReviewPendingEntryArm,
  ]),
);
export type HostNotificationCloudEntryV212 = z.infer<
  typeof hostNotificationCloudEntrySchemaV212
>;

/**
 * A team asks the person to take one of its tasks; it waits for their answer.
 * Server-written, cloud feed only.
 */
const taskMoveRequestedEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("task.move.requested"),
    outcome: z.literal("completed"),
    payload: hostNotificationPayloadSchema,
  }),
);

/**
 * A task move the person took part in ended: moved, cancelled, declined,
 * expired or cancelled for lack of progress. Server-written, cloud feed only.
 */
const taskMoveEndedEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("task.move.ended"),
    outcome: z.literal("completed"),
    payload: hostNotificationPayloadSchema,
  }),
);

/** CloudFeed `@1.13`: `@1.12`'s arms plus the two task move kinds. FROZEN. */
export const hostNotificationCloudEntrySchemaV213 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...hostNotificationCloudEntrySchemaV212.options,
    taskMoveRequestedEntryArm,
    taskMoveEndedEntryArm,
  ]),
);
export type HostNotificationCloudEntryV213 = z.infer<
  typeof hostNotificationCloudEntrySchemaV213
>;

/**
 * The image of a sandbox setup the person saved did not build. Server-written,
 * cloud feed only.
 */
const setupImageFailedEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("setup.image.failed"),
    outcome: z.literal("errored"),
    payload: hostNotificationPayloadSchema,
  }),
);

/**
 * A sandbox setup was sent to the person, who can save it. Cleared once it no
 * longer waits. Server-written, cloud feed only.
 */
const setupProposalSentEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("setup.proposal.sent"),
    outcome: z.literal("completed"),
    payload: hostNotificationPayloadSchema,
  }),
);

/** CloudFeed `@1.14`: `@1.13`'s arms plus the two sandbox setup kinds. FROZEN. */
export const hostNotificationCloudEntrySchemaV214 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...hostNotificationCloudEntrySchemaV213.options,
    setupImageFailedEntryArm,
    setupProposalSentEntryArm,
  ]),
);
export type HostNotificationCloudEntryV214 = z.infer<
  typeof hostNotificationCloudEntrySchemaV214
>;

/**
 * A bot can't answer in a service outside Traycer until a person acts: it is
 * out of credits, or its sign-in ran out. Or a message of it did not reach the
 * service (`post_failed`). One row per bot, service and cause,
 * written on the bot's computer and resolved there once the cause is gone.
 *
 * Shaped exactly like the released `needs_action` arms (`outcome: null` plus a
 * `resolvedAt` lifecycle), as `request.opened` is.
 */
const botServiceEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("bot.service"),
    outcome: z.null(),
    resolvedAt: z.number().int().nonnegative().nullable(),
    payload: hostNotificationPayloadSchema,
  }),
);

/**
 * A bot found something worth telling a person: the answer it names. The bot
 * decides which answers are.
 */
const botToldEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("bot.told"),
    outcome: z.literal("completed"),
    payload: hostNotificationPayloadSchema,
  }),
);

/**
 * An admin of a service approved a connection the person asked for, which they
 * can connect now. Server-written, cloud feed only.
 */
const connectorApprovedEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("connector.approved"),
    outcome: z.literal("completed"),
    payload: hostNotificationPayloadSchema,
  }),
);

/**
 * `@2.7`'s arms plus `bot.service` and `bot.told`; list `@2.8` / feed
 * `@1.12`. A NEW minor because a GUI that negotiated list `@2.7` or feed `@1.11` cannot absorb an
 * unknown arm.
 */
export const hostNotificationEntrySchemaV29 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...hostNotificationEntrySchemaV28.options,
    botServiceEntryArm,
    botToldEntryArm,
  ]),
);
export type HostNotificationEntryV29 = z.infer<
  typeof hostNotificationEntrySchemaV29
>;

/** CloudFeed `@1.15`: `@1.14`'s arms plus `bot.service`, `bot.told` and
 * `connector.approved`. FROZEN. */
export const hostNotificationCloudEntrySchemaV215 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...hostNotificationCloudEntrySchemaV214.options,
    botServiceEntryArm,
    botToldEntryArm,
    connectorApprovedEntryArm,
  ]),
);
export type HostNotificationCloudEntryV215 = z.infer<
  typeof hostNotificationCloudEntrySchemaV215
>;

/**
 * The person's request to an organization's owner, for a connector, ended.
 * Server-written, cloud feed only.
 */
const connectorRequestEndedEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("connector.request.ended"),
    outcome: z.literal("completed"),
    payload: hostNotificationPayloadSchema,
  }),
);

/** CloudFeed `@1.16`: `@1.15`'s arms plus `connector.request.ended`. FROZEN. */
export const hostNotificationCloudEntrySchemaV216 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...hostNotificationCloudEntrySchemaV215.options,
    connectorRequestEndedEntryArm,
  ]),
);
export type HostNotificationCloudEntryV216 = z.infer<
  typeof hostNotificationCloudEntrySchemaV216
>;

/**
 * A member claimed one of the team's computers, told to the team's other
 * members. Server-written, cloud feed only.
 */
const teamComputerClaimedEntryArm = lazySchema(() =>
  z.object({
    ...hostNotificationEntryBaseFields,
    kind: z.literal("team.computer.claimed"),
    outcome: z.literal("completed"),
    payload: hostNotificationPayloadSchema,
  }),
);

/** Frozen cloud entry union: cloudFeed `@1.16`'s arms plus
 * `team.computer.claimed`; cloudFeed `@1.17`. */
export const hostNotificationCloudEntrySchemaV217 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...hostNotificationCloudEntrySchemaV216.options,
    teamComputerClaimedEntryArm,
  ]),
);
export type HostNotificationCloudEntryV217 = z.infer<
  typeof hostNotificationCloudEntrySchemaV217
>;

/** Server-written hints carry no requester identity. Read details under live authority. */
export const hostNotificationCloudEntrySchemaV218 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...hostNotificationCloudEntrySchemaV217.options,
    z.object({
      ...hostNotificationEntryBaseFields,
      kind: z.literal("environment.join.requested"),
      outcome: z.literal("completed"),
      payload: hostNotificationPayloadSchema,
    }),
    z.object({
      ...hostNotificationEntryBaseFields,
      kind: z.literal("environment.join.answered"),
      outcome: z.literal("completed"),
      payload: hostNotificationPayloadSchema,
    }),
  ]),
);
export type HostNotificationCloudEntryV218 = z.infer<
  typeof hostNotificationCloudEntrySchemaV218
>;

/**
 * Narrows a widest-union entry to the released union. Derived from
 * {@link RELEASED_HOST_NOTIFICATION_KINDS} rather than listing the exclusions:
 * this predicate is the downgrade bridge's last guard against an
 * unrepresentable arm reaching a released client, so a new arm has to be
 * excluded by DEFAULT, not by remembering to name it here.
 */
export function isReleasedHostNotificationEntry(
  entry: HostNotificationCloudEntryV218,
): entry is HostNotificationEntry {
  return RELEASED_HOST_NOTIFICATION_KINDS.includes(entry.kind);
}

/**
 * Kinds that light the pending-prompt glyph (epic sidebar row / chat
 * indicator / cloud SQL projection) while `resolvedAt` is still `null`. The
 * GUI's `indicatorContribution` consumes this tuple directly; the host's
 * `hostNotificationsGetIndicatorState` SQL consumes its own local mirror
 * (`PENDING_PROMPT_HOST_NOTIFICATION_KINDS`, same pattern as
 * `ALL_PERSISTED_HOST_NOTIFICATION_KINDS`) - keep both lists in sync when a
 * kind is added here.
 */
export const HOST_NOTIFICATION_PENDING_PROMPT_KINDS: readonly HostNotificationKind[] =
  [
    "approval.requested",
    "interview.requested",
    "browser.human.needed",
    "feedback.drafted",
    "request.opened",
    "bot.service",
  ];

/** The kinds addressed to a team's admins (and, joined, to its newcomer). */
export const TEAM_HOST_NOTIFICATION_KINDS = [
  "team.member.removed",
  "team.member.joined",
  "team.policy.unapplied",
  "team.policy.authority_expired",
  "team.installing_admin.gone",
  "team.plan.unlinked",
  "team.pods.full",
] as const satisfies readonly HostNotificationKind[];
export type TeamHostNotificationKind =
  (typeof TEAM_HOST_NOTIFICATION_KINDS)[number];

const TEAM_HOST_NOTIFICATION_KIND_SET: ReadonlySet<HostNotificationKind> =
  new Set(TEAM_HOST_NOTIFICATION_KINDS);

export function isTeamHostNotificationKind(
  kind: HostNotificationKind,
): kind is TeamHostNotificationKind {
  return TEAM_HOST_NOTIFICATION_KIND_SET.has(kind);
}

/** The kinds every released contract version can carry. FROZEN. */
export const RELEASED_HOST_NOTIFICATION_KINDS: readonly HostNotificationKind[] =
  [
    "agent.stopped",
    "agent.stalled",
    "workspace.operation.failed",
    "approval.requested",
    "interview.requested",
  ];

/** The kinds list `@2.1` / feed `@1.1` carry. FROZEN with those minors. */
export const V21_HOST_NOTIFICATION_KINDS: readonly HostNotificationKind[] = [
  ...RELEASED_HOST_NOTIFICATION_KINDS,
  "host.operation.finished",
];

/**
 * The kinds list `@2.2` / feed `@1.2` and `@1.3` / cloudFeed `@1.1` and `@1.2`
 * carry. FROZEN with those minors.
 */
export const V22_HOST_NOTIFICATION_KINDS: readonly HostNotificationKind[] = [
  ...V21_HOST_NOTIFICATION_KINDS,
  "browser.human.needed",
];

/**
 * The kinds list `@2.3` / feed `@1.4` and `@1.5` / cloudFeed `@1.3` carry.
 * FROZEN with those minors.
 */
export const V23_HOST_NOTIFICATION_KINDS: readonly HostNotificationKind[] = [
  ...V22_HOST_NOTIFICATION_KINDS,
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
];

/**
 * The kinds list `@2.4` / feed `@1.6` / cloudFeed `@1.4` carry. The list and
 * the feed stay here: `sandbox.notice` is a cloud-feed row only.
 */
export const V24_HOST_NOTIFICATION_KINDS: readonly HostNotificationKind[] = [
  ...V23_HOST_NOTIFICATION_KINDS,
  "environment.move.stalled",
  "environment.apply.failed",
  "team.role.changed",
  "team.host.returned",
  "secret.removed",
];

/** Frozen cloudFeed @1.5 vocabulary. */
export const V25_CLOUD_NOTIFICATION_KINDS: readonly HostNotificationKind[] = [
  ...V24_HOST_NOTIFICATION_KINDS,
  "sandbox.notice",
];
/** Origin-store vocabulary from list @2.5 / feed @1.7 onward. */
export const V26_HOST_NOTIFICATION_KINDS: readonly HostNotificationKind[] = [
  ...V24_HOST_NOTIFICATION_KINDS,
  "notification.hooks.removed",
];
/** Frozen cloudFeed @1.6 vocabulary. */
export const V26_CLOUD_NOTIFICATION_KINDS: readonly HostNotificationKind[] = [
  ...V25_CLOUD_NOTIFICATION_KINDS,
  "notification.hooks.removed",
];
/** Origin-store vocabulary from list @2.6 / feed @1.8 onward. */
export const V27_HOST_NOTIFICATION_KINDS: readonly HostNotificationKind[] = [
  ...V26_HOST_NOTIFICATION_KINDS,
  "feedback.drafted",
];
/** Frozen cloudFeed @1.7 vocabulary. */
export const V27_CLOUD_NOTIFICATION_KINDS: readonly HostNotificationKind[] = [
  ...V26_CLOUD_NOTIFICATION_KINDS,
  "feedback.drafted",
];
/** Origin-store vocabulary of list @2.7 / feed @1.11. */
export const V28_HOST_NOTIFICATION_KINDS: readonly HostNotificationKind[] = [
  ...V27_HOST_NOTIFICATION_KINDS,
  "request.opened",
];
/** Origin-store vocabulary from list @2.8 / feed @1.12 onward. */
export const V29_HOST_NOTIFICATION_KINDS: readonly HostNotificationKind[] = [
  ...V28_HOST_NOTIFICATION_KINDS,
  "bot.service",
  "bot.told",
];
/** Frozen cloudFeed @1.8 vocabulary. */
export const V28_CLOUD_NOTIFICATION_KINDS: readonly HostNotificationKind[] = [
  ...V27_CLOUD_NOTIFICATION_KINDS,
  "access.readonly.retired",
];
/** Frozen cloudFeed @1.9 vocabulary. */
export const V29_CLOUD_NOTIFICATION_KINDS: readonly HostNotificationKind[] = [
  ...V28_CLOUD_NOTIFICATION_KINDS,
  "collab.invited",
  "collab.role.changed",
  "collab.revoked",
  "collab.thread.created",
  "collab.comment.added",
  "collab.thread.resolved",
  "collab.thread.deleted",
];
/** Frozen cloudFeed @1.10 vocabulary. */
export const V210_CLOUD_NOTIFICATION_KINDS: readonly HostNotificationKind[] = [
  ...V29_CLOUD_NOTIFICATION_KINDS,
  "request.opened",
];
/** Frozen cloudFeed @1.11 vocabulary. */
export const V211_CLOUD_NOTIFICATION_KINDS: readonly HostNotificationKind[] = [
  ...V210_CLOUD_NOTIFICATION_KINDS,
  "a2a.review.decided",
];
/** Frozen cloudFeed @1.12 vocabulary. */
export const V212_CLOUD_NOTIFICATION_KINDS: readonly HostNotificationKind[] = [
  ...V211_CLOUD_NOTIFICATION_KINDS,
  "a2a.review.pending",
];
/** Frozen cloudFeed @1.13 vocabulary. */
export const V213_CLOUD_NOTIFICATION_KINDS: readonly HostNotificationKind[] = [
  ...V212_CLOUD_NOTIFICATION_KINDS,
  "task.move.requested",
  "task.move.ended",
];
/** Frozen cloudFeed @1.14 vocabulary. */
export const V214_CLOUD_NOTIFICATION_KINDS: readonly HostNotificationKind[] = [
  ...V213_CLOUD_NOTIFICATION_KINDS,
  "setup.image.failed",
  "setup.proposal.sent",
];
/** Frozen cloudFeed @1.15 vocabulary. */
export const V215_CLOUD_NOTIFICATION_KINDS: readonly HostNotificationKind[] = [
  ...V214_CLOUD_NOTIFICATION_KINDS,
  "bot.service",
  "bot.told",
  "connector.approved",
];
/** Frozen cloudFeed @1.16 vocabulary. */
export const V216_CLOUD_NOTIFICATION_KINDS: readonly HostNotificationKind[] = [
  ...V215_CLOUD_NOTIFICATION_KINDS,
  "connector.request.ended",
];
/** Frozen cloudFeed `@1.17` vocabulary. */
export const V217_CLOUD_NOTIFICATION_KINDS: readonly HostNotificationKind[] = [
  ...V216_CLOUD_NOTIFICATION_KINDS,
  "team.computer.claimed",
];
/** Every kind this build can carry, on the newest version of each surface. */
export const ALL_HOST_NOTIFICATION_KINDS: readonly HostNotificationKind[] = [
  ...V217_CLOUD_NOTIFICATION_KINDS,
  "environment.join.requested",
  "environment.join.answered",
];

/**
 * The one negotiated-version → visible-kinds projection.
 *
 * Every read path that serves a specific connection - unary pages, stream
 * snapshots, live frames, cursors, and summaries - derives its filter from
 * here rather than re-deriving "is this caller new enough". A caller that
 * negotiated an older version must never observe a kind its parser cannot
 * represent, and the exclusion has to happen INSIDE the query: filtering
 * after the fact yields short pages, cursors that skip rows, and counts that
 * disagree with the page they summarize.
 */
export type HostNotificationsSurface =
  | { readonly method: "host.notifications.list" }
  | { readonly method: "host.notifications.feed.subscribe" }
  | { readonly method: "host.notifications.subscribe" }
  | { readonly method: "host.notifications.cloudFeed.subscribe" };

/**
 * Enumerated per SUPPORTED major, never `major > N`.
 *
 * A major bump is breaking by definition: a future `list@3.0` could close its
 * entry union around a different set of arms, so treating "newer than the
 * majors I know" as "carries everything I know" would hand it kinds it may not
 * be able to represent. An unknown major therefore falls through to the
 * released set - the only set every contract in this family has ever carried -
 * which fails in the safe direction (a row is withheld, never leaked). When a
 * real major 3 ships it adds its own case here and the fallthrough stops
 * applying to it.
 */
export function visibleHostNotificationKinds(
  surface: HostNotificationsSurface,
  schemaVersion: { readonly major: number; readonly minor: number },
): readonly HostNotificationKind[] {
  switch (surface.method) {
    case "host.notifications.list":
      if (schemaVersion.major === 1) return RELEASED_HOST_NOTIFICATION_KINDS;
      if (schemaVersion.major === 2) {
        if (schemaVersion.minor >= 8) return V29_HOST_NOTIFICATION_KINDS;
        if (schemaVersion.minor === 7) return V28_HOST_NOTIFICATION_KINDS;
        if (schemaVersion.minor === 6) return V27_HOST_NOTIFICATION_KINDS;
        if (schemaVersion.minor === 5) return V26_HOST_NOTIFICATION_KINDS;
        if (schemaVersion.minor === 4) return V24_HOST_NOTIFICATION_KINDS;
        if (schemaVersion.minor === 3) return V23_HOST_NOTIFICATION_KINDS;
        if (schemaVersion.minor === 2) return V22_HOST_NOTIFICATION_KINDS;
        return schemaVersion.minor === 1
          ? V21_HOST_NOTIFICATION_KINDS
          : RELEASED_HOST_NOTIFICATION_KINDS;
      }
      return RELEASED_HOST_NOTIFICATION_KINDS;
    case "host.notifications.feed.subscribe":
      if (schemaVersion.major === 1) {
        if (schemaVersion.minor >= 12) return V29_HOST_NOTIFICATION_KINDS;
        if (schemaVersion.minor === 11) return V28_HOST_NOTIFICATION_KINDS;
        if (schemaVersion.minor >= 8) return V27_HOST_NOTIFICATION_KINDS;
        if (schemaVersion.minor === 7) return V26_HOST_NOTIFICATION_KINDS;
        if (schemaVersion.minor === 6) return V24_HOST_NOTIFICATION_KINDS;
        // `@1.4` and `@1.5` share one entry union; `@1.5` added a client frame.
        if (schemaVersion.minor >= 4) return V23_HOST_NOTIFICATION_KINDS;
        // `@1.2` and `@1.3` share one entry union; `@1.3` added a frame kind.
        if (schemaVersion.minor >= 2) return V22_HOST_NOTIFICATION_KINDS;
        return schemaVersion.minor === 1
          ? V21_HOST_NOTIFICATION_KINDS
          : RELEASED_HOST_NOTIFICATION_KINDS;
      }
      return RELEASED_HOST_NOTIFICATION_KINDS;
    // The frozen host-v1.1.7 stream has no successor minor and never will.
    case "host.notifications.subscribe":
      return RELEASED_HOST_NOTIFICATION_KINDS;
    // The cloud relay serves every subscriber from one shared replica, so this
    // projection is what keeps a `@1.0` subscriber's rows AND summary closed
    // over the arms its parser can represent - the relay derives its
    // compatibility buckets from here rather than re-deciding `minor >= 1`.
    case "host.notifications.cloudFeed.subscribe":
      if (schemaVersion.major === 1) {
        if (schemaVersion.minor >= 18) return ALL_HOST_NOTIFICATION_KINDS;
        if (schemaVersion.minor === 17) return V217_CLOUD_NOTIFICATION_KINDS;
        if (schemaVersion.minor === 16) return V216_CLOUD_NOTIFICATION_KINDS;
        if (schemaVersion.minor === 15) return V215_CLOUD_NOTIFICATION_KINDS;
        if (schemaVersion.minor === 14) return V214_CLOUD_NOTIFICATION_KINDS;
        if (schemaVersion.minor === 13) return V213_CLOUD_NOTIFICATION_KINDS;
        if (schemaVersion.minor === 12) return V212_CLOUD_NOTIFICATION_KINDS;
        if (schemaVersion.minor === 11) return V211_CLOUD_NOTIFICATION_KINDS;
        if (schemaVersion.minor === 10) return V210_CLOUD_NOTIFICATION_KINDS;
        if (schemaVersion.minor === 9) return V29_CLOUD_NOTIFICATION_KINDS;
        if (schemaVersion.minor === 8) return V28_CLOUD_NOTIFICATION_KINDS;
        if (schemaVersion.minor === 7) return V27_CLOUD_NOTIFICATION_KINDS;
        if (schemaVersion.minor === 6) return V26_CLOUD_NOTIFICATION_KINDS;
        if (schemaVersion.minor === 5) return V25_CLOUD_NOTIFICATION_KINDS;
        if (schemaVersion.minor === 4) return V24_HOST_NOTIFICATION_KINDS;
        if (schemaVersion.minor === 3) return V23_HOST_NOTIFICATION_KINDS;
        // `@1.1` and `@1.2` share one entry union; `@1.2` added a frame kind.
        return schemaVersion.minor >= 1
          ? V22_HOST_NOTIFICATION_KINDS
          : RELEASED_HOST_NOTIFICATION_KINDS;
      }
      return RELEASED_HOST_NOTIFICATION_KINDS;
  }
}

/**
 * Whether the negotiated stream contract declares a `channelEmission` frame.
 *
 * Enumerated per supported (method, major) for the same reason the visibility
 * projection is: an unknown line gets `false`, so a future version that drops
 * the frame - or that this build simply does not know - cannot be sent one.
 * This answers only "does the frame exist on this wire"; WHICH rows may appear
 * in it is the separate question `visibleHostNotificationKinds` answers, and
 * both gates apply.
 */
export function streamCarriesChannelEmissionFrame(
  surface: HostNotificationsSurface,
  schemaVersion: { readonly major: number; readonly minor: number },
): boolean {
  switch (surface.method) {
    // All installed v1 feed minors declare the frame.
    case "host.notifications.feed.subscribe":
      return schemaVersion.major === 1;
    // The frozen released stream declares it at its only version.
    case "host.notifications.subscribe":
      return schemaVersion.major === 1 && schemaVersion.minor === 0;
    // Unary: no frames at all.
    case "host.notifications.list":
      return false;
    // The cloud feed carries no channel emissions.
    case "host.notifications.cloudFeed.subscribe":
      return false;
  }
}

/**
 * Kinds no notification surface shows any more: the notification center
 * carries agent states only. The server no longer writes them, and a read
 * leaves out any row a store still holds. Released contracts already exclude
 * every one, so no released caller's exclusion changes.
 *
 * `team.role.changed` is deliberately NOT here. A member is told their own
 * role moved the way a task's collaborators are told theirs did, so that kind
 * is read in the center like any other row — and announced nowhere live, which
 * the clients own through their own live-announce set, mirrored by the server's
 * own push set.
 */
export const RETIRED_HOST_NOTIFICATION_KINDS: readonly HostNotificationKind[] =
  [
    "environment.apply.failed",
    "sandbox.notice",
    "environment.move.stalled",
    "team.pods.full",
    "team.member.removed",
    "team.member.joined",
    "team.policy.unapplied",
    "team.policy.authority_expired",
    "team.installing_admin.gone",
    "team.plan.unlinked",
    "team.host.returned",
    "secret.grant.requested",
    "secret.export.minted",
    "secret.rotated",
    "secret.removed",
    "notification.hooks.removed",
  ];

/**
 * The complement of {@link visibleHostNotificationKinds}, plus the
 * {@link RETIRED_HOST_NOTIFICATION_KINDS} at every version. Read paths filter
 * on this rather than on the visible set, so the retired kinds leave pages,
 * cursors and summaries alike.
 */
export function hiddenHostNotificationKinds(
  surface: HostNotificationsSurface,
  schemaVersion: { readonly major: number; readonly minor: number },
): readonly HostNotificationKind[] {
  const visible = new Set(visibleHostNotificationKinds(surface, schemaVersion));
  return ALL_HOST_NOTIFICATION_KINDS.filter(
    (kind) =>
      !visible.has(kind) || RETIRED_HOST_NOTIFICATION_KINDS.includes(kind),
  );
}

export const hostNotificationCursorSchemaV10 = lazySchema(() =>
  z.object({
    updatedAt: z.number().int().nonnegative(),
    id: z.string(),
  }),
);
export type HostNotificationCursorV10 = z.infer<
  typeof hostNotificationCursorSchemaV10
>;

export const hostNotificationsChronologicalCursorSchema = lazySchema(() =>
  z.object({
    kind: z.literal("chronological"),
    updatedAt: z.number().int().nonnegative(),
    id: z.string(),
  }),
);
export type HostNotificationsChronologicalCursor = z.infer<
  typeof hostNotificationsChronologicalCursorSchema
>;

export const hostNotificationsAttentionTierSchema = lazySchema(() =>
  z.enum(["blocking", "failure"]),
);
export type HostNotificationsAttentionTier = z.infer<
  typeof hostNotificationsAttentionTierSchema
>;

export const hostNotificationsAttentionCursorSchema = lazySchema(() =>
  z.object({
    kind: z.literal("attention"),
    tier: hostNotificationsAttentionTierSchema,
    updatedAt: z.number().int().nonnegative(),
    id: z.string(),
  }),
);
export type HostNotificationsAttentionCursor = z.infer<
  typeof hostNotificationsAttentionCursorSchema
>;

export const hostNotificationsCursorSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    hostNotificationsChronologicalCursorSchema,
    hostNotificationsAttentionCursorSchema,
  ]),
);

export const hostNotificationsSummarySchema = lazySchema(() =>
  z.object({
    unreadCount: z.number().int().nonnegative(),
    attentionCount: z.number().int().nonnegative(),
  }),
);
export type HostNotificationsSummary = z.infer<
  typeof hostNotificationsSummarySchema
>;

/** One severity's share of a feed summary's two totals. */
const hostNotificationSeverityCountsSchema = lazySchema(() =>
  z.object({
    unread: z.number().int().nonnegative(),
    attention: z.number().int().nonnegative(),
  }),
);

/**
 * Feed `@1.10` summary: the totals plus `bySeverity`, the same two counts
 * per row severity under the same exclusions. Each row counts under its own
 * severity, so a bot's answer (minted `done`, counted in attention by what it
 * is) is in `done.attention`. Each total is the sum of its four buckets.
 *
 * A host serving `@1.10` always sends `bySeverity`. It is optional so a
 * client that parses every minor through the newest union (`@1.10`'s, which
 * is a superset of every older one) still accepts an older host's summary,
 * which has no breakdown; such a client falls back to the totals.
 */
export const hostNotificationsSummarySchemaV110 = lazySchema(() =>
  hostNotificationsSummarySchema.extend({
    bySeverity: z
      .object({
        info: hostNotificationSeverityCountsSchema,
        needs_action: hostNotificationSeverityCountsSchema,
        failure: hostNotificationSeverityCountsSchema,
        done: hostNotificationSeverityCountsSchema,
      })
      .optional(),
  }),
);
export type HostNotificationsSummaryV110 = z.infer<
  typeof hostNotificationsSummarySchemaV110
>;

/**
 * Durable-home projection lanes for the notification feed. A row with an epic
 * belongs to that epic's current durable home. Entity-less rows are the one
 * explicit exception: the producing host owns its local-plane copy, while a
 * different origin belongs to the cloud plane. That origin policy makes a
 * replicated entity-less row visible exactly once without inventing an epic
 * association that does not exist.
 */
export const hostNotificationsHomeSchema = lazySchema(() =>
  z.enum(["local", "cloud"]),
);
export type HostNotificationsHome = z.infer<typeof hostNotificationsHomeSchema>;

/**
 * The tie-break order between the two homes, NOT a display order. Rows from
 * both lanes render newest first by `createdAt`, which is the origin host's
 * clock in each lane and therefore comparable across them; this order decides
 * only between rows of the same instant. Each lane still pages with its own
 * cursor. What must never be compared across lanes is the cloud row's arrival
 * and marker-touch timestamps, which are not origin time at all.
 */
export const HOST_NOTIFICATIONS_HOME_ORDER = ["local", "cloud"] as const;

const hostNotificationsLocalPartitionSchema = lazySchema(() =>
  z.object({
    home: z.literal("local"),
    order: z.literal(0),
  }),
);

const hostNotificationsCloudPartitionSchema = lazySchema(() =>
  z.object({
    home: z.literal("cloud"),
    order: z.literal(1),
    /** Cloud feed snapshots are complete, so their partition cursor is exact
     * and exhausted by definition. */
    nextCursor: z.null(),
  }),
);

/** Every exact-removal list on the wire must be duplicate-free: a repeated
 * id would double-apply a deletion in the renderer's normalized replica. */
function nonDuplicateIdArraySchema(min: number) {
  return z
    .array(z.string())
    .min(min)
    .refine((ids) => new Set(ids).size === ids.length, {
      message: "removedIds must not contain duplicate ids",
    });
}

export const hostNotificationsListRequestSchemaV10 = lazySchema(() =>
  z.object({
    filter: hostNotificationFilterSchemaV10,
    limit: z.number().int().min(1).max(500),
    cursor: hostNotificationCursorSchemaV10.optional(),
  }),
);
export type HostNotificationsListRequestV10 = z.infer<
  typeof hostNotificationsListRequestSchemaV10
>;

export const hostNotificationsListResponseSchemaV10 = lazySchema(() =>
  z.object({
    entries: z.array(hostNotificationEntrySchema),
    nextCursor: hostNotificationCursorSchemaV10.nullable(),
  }),
);
export type HostNotificationsListResponseV10 = z.infer<
  typeof hostNotificationsListResponseSchemaV10
>;

const hostNotificationsAttentionListRequestSchema = lazySchema(() =>
  z.object({
    filter: z.literal("attention"),
    limit: z.number().int().min(1).max(500),
    cursor: hostNotificationsAttentionCursorSchema.optional(),
  }),
);
const hostNotificationsRecentListRequestSchema = lazySchema(() =>
  z.object({
    filter: z.literal("recent"),
    limit: z.number().int().min(1).max(500),
    cursor: hostNotificationsChronologicalCursorSchema.optional(),
  }),
);
const hostNotificationsUnreadRecentListRequestSchema = lazySchema(() =>
  z.object({
    filter: z.literal("unreadRecent"),
    limit: z.number().int().min(1).max(500),
    cursor: hostNotificationsChronologicalCursorSchema.optional(),
  }),
);
export const hostNotificationsListRequestSchema = lazySchema(() =>
  z.discriminatedUnion("filter", [
    hostNotificationsAttentionListRequestSchema,
    hostNotificationsRecentListRequestSchema,
    hostNotificationsUnreadRecentListRequestSchema,
  ]),
);
export type HostNotificationsListRequest = z.infer<
  typeof hostNotificationsListRequestSchema
>;

/** The home-selected V2.2 request is a NEW union variant. Keeping the frozen
 * V2.1 variants below byte-identical is what makes this an additive minor
 * rather than a subtly rewritten released arm. */
const hostNotificationsLocalHomeAttentionListRequestSchema = lazySchema(() =>
  hostNotificationsAttentionListRequestSchema.extend({
    home: z.literal("local"),
  }),
);
const hostNotificationsLocalHomeRecentListRequestSchema = lazySchema(() =>
  hostNotificationsRecentListRequestSchema.extend({
    home: z.literal("local"),
  }),
);
const hostNotificationsLocalHomeUnreadRecentListRequestSchema = lazySchema(() =>
  hostNotificationsUnreadRecentListRequestSchema.extend({
    home: z.literal("local"),
  }),
);
/** `@2.2`: an exact durable-home projection for the local origin plane. */
export const hostNotificationsListRequestSchemaV22 = lazySchema(() =>
  z.union([
    hostNotificationsLocalHomeAttentionListRequestSchema,
    hostNotificationsLocalHomeRecentListRequestSchema,
    hostNotificationsLocalHomeUnreadRecentListRequestSchema,
    hostNotificationsAttentionListRequestSchema,
    hostNotificationsRecentListRequestSchema,
    hostNotificationsUnreadRecentListRequestSchema,
  ]),
);
export type HostNotificationsListRequestV22 = z.infer<
  typeof hostNotificationsListRequestSchemaV22
>;

export const hostNotificationsListResponseSchema = lazySchema(() =>
  z.object({
    entries: z.array(hostNotificationEntrySchema),
    nextCursor: hostNotificationsCursorSchema.nullable(),
  }),
);
export type HostNotificationsListResponse = z.infer<
  typeof hostNotificationsListResponseSchema
>;

/** `@2.1` response: identical projection, widened entry union. */
export const hostNotificationsListResponseSchemaV21 = lazySchema(() =>
  z.object({
    entries: z.array(hostNotificationEntrySchemaV21),
    nextCursor: hostNotificationsCursorSchema.nullable(),
  }),
);
export type HostNotificationsListResponseV21 = z.infer<
  typeof hostNotificationsListResponseSchemaV21
>;

/** `@2.2` response: identical projection, entry union widened again. */
export const hostNotificationsListResponseSchemaV22 = lazySchema(() =>
  z.object({
    entries: z.array(hostNotificationEntrySchemaV22),
    nextCursor: hostNotificationsCursorSchema.nullable(),
  }),
);
export type HostNotificationsListResponseV22 = z.infer<
  typeof hostNotificationsListResponseSchemaV22
>;

/** `@2.3` uses {@link hostNotificationEntrySchemaV23}. */
export const hostNotificationsListResponseSchemaV23 = lazySchema(() =>
  z.object({
    entries: z.array(hostNotificationEntrySchemaV23),
    nextCursor: hostNotificationsCursorSchema.nullable(),
  }),
);
export type HostNotificationsListResponseV23 = z.infer<
  typeof hostNotificationsListResponseSchemaV23
>;

/** `@2.4` response: identical projection, entry union widened by the five
 * environments-redesign arms. */
export const hostNotificationsListResponseSchemaV24 = lazySchema(() =>
  z.object({
    entries: z.array(hostNotificationEntrySchemaV24),
    nextCursor: hostNotificationsCursorSchema.nullable(),
  }),
);
export type HostNotificationsListResponseV24 = z.infer<
  typeof hostNotificationsListResponseSchemaV24
>;

export const hostNotificationsListResponseSchemaV25 = lazySchema(() =>
  z.object({
    entries: z.array(hostNotificationEntrySchemaV26),
    nextCursor: hostNotificationsCursorSchema.nullable(),
  }),
);
export type HostNotificationsListResponseV25 = z.infer<
  typeof hostNotificationsListResponseSchemaV25
>;

export const hostNotificationsListResponseSchemaV27 = lazySchema(() =>
  z.object({
    entries: z.array(hostNotificationEntrySchemaV28),
    nextCursor: hostNotificationsCursorSchema.nullable(),
  }),
);
export type HostNotificationsListResponseV27 = z.infer<
  typeof hostNotificationsListResponseSchemaV27
>;

export const hostNotificationsListResponseSchemaV28 = lazySchema(() =>
  z.object({
    entries: z.array(hostNotificationEntrySchemaV29),
    nextCursor: hostNotificationsCursorSchema.nullable(),
  }),
);
export type HostNotificationsListResponseV28 = z.infer<
  typeof hostNotificationsListResponseSchemaV28
>;

export const hostNotificationsListResponseSchemaV26 = lazySchema(() =>
  z.object({
    entries: z.array(hostNotificationEntrySchemaV27),
    nextCursor: hostNotificationsCursorSchema.nullable(),
  }),
);
export type HostNotificationsListResponseV26 = z.infer<
  typeof hostNotificationsListResponseSchemaV26
>;

export const hostNotificationsEntityRefSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    chatId: z.string().optional(),
  }),
);
export type HostNotificationsEntityRef = z.infer<
  typeof hostNotificationsEntityRefSchema
>;

/**
 * The entity branch is an atomic view-consumption request. `{ epicId }`
 * consumes Task-level (`chatId IS NULL`) rows only. `{ epicId, chatId }`
 * consumes those Task-level rows plus the named child, never sibling chats.
 */
export const hostNotificationsMarkReadRequestSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("ids"),
      ids: z.array(z.string()).min(1),
    }),
    z.object({
      kind: z.literal("entity"),
      entity: hostNotificationsEntityRefSchema,
    }),
  ]),
);
export type HostNotificationsMarkReadRequest = z.infer<
  typeof hostNotificationsMarkReadRequestSchema
>;

export const hostNotificationsMarkReadResponseSchema = lazySchema(() =>
  z.object({}),
);
export type HostNotificationsMarkReadResponse = z.infer<
  typeof hostNotificationsMarkReadResponseSchema
>;

export const hostNotificationsMarkAllReadRequestSchema = lazySchema(() =>
  z.object({
    beforeUpdatedAt: z.number().int().nonnegative(),
  }),
);
export type HostNotificationsMarkAllReadRequest = z.infer<
  typeof hostNotificationsMarkAllReadRequestSchema
>;

/** `@1.1`: restrict the destructive bulk action to the local durable-home
 * partition. Without this selector a mixed-plane host origin retains cloud
 * replicas and a mark-all would silently touch the wrong plane. */
export const hostNotificationsMarkAllReadRequestSchemaV11 = lazySchema(() =>
  hostNotificationsMarkAllReadRequestSchema.extend({
    home: z.literal("local").optional(),
  }),
);
export type HostNotificationsMarkAllReadRequestV11 = z.infer<
  typeof hostNotificationsMarkAllReadRequestSchemaV11
>;

export const hostNotificationsMarkAllReadResponseSchema = lazySchema(() =>
  z.object({}),
);
export type HostNotificationsMarkAllReadResponse = z.infer<
  typeof hostNotificationsMarkAllReadResponseSchema
>;

export const hostNotificationsClearAllRequestSchema = lazySchema(() =>
  z.object({
    beforeUpdatedAt: z.number().int().nonnegative(),
  }),
);
export type HostNotificationsClearAllRequest = z.infer<
  typeof hostNotificationsClearAllRequestSchema
>;

/**
 * `@1.1`: restrict the destructive bulk CLEAR to the local durable-home
 * partition - the same selector, spelled the same way, as
 * `markAllRead@1.1` directly above.
 *
 * The two shipped apart, and that gap is the defect: a mixed-plane renderer
 * already sends `home: "local"` on `list@2.2`, `markAllRead@1.1` and
 * `indicatorState@1.1`, so the feed it is LOOKING AT is the local partition -
 * while `clearAll` could only say `beforeUpdatedAt` and cleared the whole
 * origin. Clear is the least recoverable of the four, and it was the only one
 * that could not name what it meant.
 *
 * `z.literal("local")` rather than a two-value enum, matching `markAllRead`:
 * absence already means "the whole origin", which is the released behaviour
 * and the only other thing a caller can want.
 */
export const hostNotificationsClearAllRequestSchemaV11 = lazySchema(() =>
  hostNotificationsClearAllRequestSchema.extend({
    home: z.literal("local").optional(),
  }),
);
export type HostNotificationsClearAllRequestV11 = z.infer<
  typeof hostNotificationsClearAllRequestSchemaV11
>;

export const hostNotificationsClearAllResponseSchema = lazySchema(() =>
  z.object({}),
);
export type HostNotificationsClearAllResponse = z.infer<
  typeof hostNotificationsClearAllResponseSchema
>;

export const hostNotificationsSubscribeOpenRequestSchemaV10 = lazySchema(() =>
  z.object({
    filter: hostNotificationFilterSchemaV10,
    initialLimit: z.number().int().min(1).max(500),
  }),
);
export type HostNotificationsSubscribeOpenRequestV10 = z.infer<
  typeof hostNotificationsSubscribeOpenRequestSchemaV10
>;

export const hostNotificationsSubscribeOpenRequestSchema = lazySchema(() =>
  z.object({
    initialAttentionLimit: z.number().int().min(1).max(500),
    initialRecentLimit: z.number().int().min(1).max(500),
  }),
);
export type HostNotificationsSubscribeOpenRequest = z.infer<
  typeof hostNotificationsSubscribeOpenRequestSchema
>;

export const hostNotificationsChannelEmissionReasonSchema = lazySchema(() =>
  z.enum(["new", "coalesced"]),
);
export type HostNotificationsChannelEmissionReason = z.infer<
  typeof hostNotificationsChannelEmissionReasonSchema
>;

export const hostNotificationsPresenceEntitySchema = lazySchema(() =>
  z.object({
    epicId: z.string().optional(),
    chatId: z.string().optional(),
  }),
);
export type HostNotificationsPresenceEntity = z.infer<
  typeof hostNotificationsPresenceEntitySchema
>;

export const hostNotificationsSubscribeServerFrameSchemaV10 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("snapshot"),
      ...textFrameFields,
      entries: z.array(hostNotificationEntrySchema),
    }),
    z.object({
      kind: z.literal("upserted"),
      ...textFrameFields,
      entry: hostNotificationEntrySchema,
    }),
    z.object({
      kind: z.literal("readStateChanged"),
      ...textFrameFields,
      ids: z.array(z.string()).min(1),
      entityRefs: z.array(hostNotificationsEntityRefSchema),
      readAt: z.number().int().nonnegative().nullable(),
      resolvedAt: z.number().int().nonnegative().nullable(),
    }),
    z.object({
      kind: z.literal("cleared"),
      ...textFrameFields,
      beforeUpdatedAt: z.number().int().nonnegative(),
    }),
    z.object({
      kind: z.literal("channelEmission"),
      ...textFrameFields,
      emissionId: z.string(),
      channelId: hostNotificationChannelIdSchema,
      severity: hostNotificationSeveritySchema,
      rows: z.array(hostNotificationEntrySchema).min(1),
      reason: hostNotificationsChannelEmissionReasonSchema,
    }),
    z.object({
      kind: z.literal("pong"),
      ...textFrameFields,
    }),
  ]),
);
export type HostNotificationsSubscribeServerFrameV10 = z.infer<
  typeof hostNotificationsSubscribeServerFrameSchemaV10
>;

export const hostNotificationsSubscribeServerFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("snapshot"),
      ...textFrameFields,
      attention: z.object({
        entries: z.array(hostNotificationEntrySchema),
        nextCursor: hostNotificationsAttentionCursorSchema.nullable(),
      }),
      recent: z.object({
        entries: z.array(hostNotificationEntrySchema),
        nextCursor: hostNotificationsChronologicalCursorSchema.nullable(),
      }),
      summary: hostNotificationsSummarySchema,
    }),
    z.object({
      kind: z.literal("upserted"),
      ...textFrameFields,
      entry: hostNotificationEntrySchema,
      removedIds: nonDuplicateIdArraySchema(0),
      summary: hostNotificationsSummarySchema,
    }),
    z.object({
      kind: z.literal("readStateChanged"),
      ...textFrameFields,
      ids: z.array(z.string()).min(1),
      // Supplementary targeted-invalidation hints. Legacy/entity-less rows
      // legitimately emit an empty set; ids and state timestamps are canonical.
      entityRefs: z.array(hostNotificationsEntityRefSchema),
      readAt: z.number().int().nonnegative().nullable(),
      resolvedAt: z.number().int().nonnegative().nullable(),
      removedIds: nonDuplicateIdArraySchema(0),
      summary: hostNotificationsSummarySchema,
    }),
    z.object({
      // Removal-only lifecycle frame: emitted when a mutation prunes rows
      // and no changed row survives retention, so there is no upsert/
      // read-state payload to carry.
      kind: z.literal("removed"),
      ...textFrameFields,
      removedIds: nonDuplicateIdArraySchema(1),
      summary: hostNotificationsSummarySchema,
    }),
    z.object({
      kind: z.literal("cleared"),
      ...textFrameFields,
      beforeUpdatedAt: z.number().int().nonnegative(),
      removedIds: nonDuplicateIdArraySchema(0),
      summary: hostNotificationsSummarySchema,
    }),
    z.object({
      kind: z.literal("channelEmission"),
      ...textFrameFields,
      emissionId: z.string(),
      channelId: hostNotificationChannelIdSchema,
      severity: hostNotificationSeveritySchema,
      rows: z.array(hostNotificationEntrySchema).min(1),
      reason: hostNotificationsChannelEmissionReasonSchema,
    }),
    z.object({
      kind: z.literal("pong"),
      ...textFrameFields,
    }),
  ]),
);
export type HostNotificationsSubscribeServerFrame = z.infer<
  typeof hostNotificationsSubscribeServerFrameSchema
>;

/**
 * Feed `@1.1` server frames: the released `@1.0` union with every entry-
 * carrying slot widened to `hostNotificationEntrySchemaV21`.
 *
 * Written out in full rather than derived from the `@1.0` union. The released
 * shape above must stay byte-identical forever, and a shared builder would let
 * a future edit here silently rewrite it - the same reason `@1.0`'s own frames
 * are spelled out separately from the legacy `V10` union.
 */
const hostNotificationsSnapshotSchemaV11 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    attention: z.object({
      entries: z.array(hostNotificationEntrySchemaV21),
      nextCursor: hostNotificationsAttentionCursorSchema.nullable(),
    }),
    recent: z.object({
      entries: z.array(hostNotificationEntrySchemaV21),
      nextCursor: hostNotificationsChronologicalCursorSchema.nullable(),
    }),
    summary: hostNotificationsSummarySchema,
  }),
);
const hostNotificationsUpsertedSchemaV11 = lazySchema(() =>
  z.object({
    kind: z.literal("upserted"),
    ...textFrameFields,
    entry: hostNotificationEntrySchemaV21,
    removedIds: nonDuplicateIdArraySchema(0),
    summary: hostNotificationsSummarySchema,
  }),
);
const hostNotificationsReadStateChangedSchemaV11 = lazySchema(() =>
  z.object({
    kind: z.literal("readStateChanged"),
    ...textFrameFields,
    ids: z.array(z.string()).min(1),
    entityRefs: z.array(hostNotificationsEntityRefSchema),
    readAt: z.number().int().nonnegative().nullable(),
    resolvedAt: z.number().int().nonnegative().nullable(),
    removedIds: nonDuplicateIdArraySchema(0),
    summary: hostNotificationsSummarySchema,
  }),
);
const hostNotificationsRemovedSchemaV11 = lazySchema(() =>
  z.object({
    kind: z.literal("removed"),
    ...textFrameFields,
    removedIds: nonDuplicateIdArraySchema(1),
    summary: hostNotificationsSummarySchema,
  }),
);
const hostNotificationsClearedSchemaV11 = lazySchema(() =>
  z.object({
    kind: z.literal("cleared"),
    ...textFrameFields,
    beforeUpdatedAt: z.number().int().nonnegative(),
    removedIds: nonDuplicateIdArraySchema(0),
    summary: hostNotificationsSummarySchema,
  }),
);
const hostNotificationsChannelEmissionSchemaV11 = lazySchema(() =>
  z.object({
    kind: z.literal("channelEmission"),
    ...textFrameFields,
    emissionId: z.string(),
    channelId: hostNotificationChannelIdSchema,
    severity: hostNotificationSeveritySchema,
    rows: z.array(hostNotificationEntrySchemaV21).min(1),
    reason: hostNotificationsChannelEmissionReasonSchema,
  }),
);
const hostNotificationsPongSchemaV11 = lazySchema(() =>
  z.object({
    kind: z.literal("pong"),
    ...textFrameFields,
  }),
);
export const hostNotificationsSubscribeServerFrameSchemaV11 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    hostNotificationsSnapshotSchemaV11,
    hostNotificationsUpsertedSchemaV11,
    hostNotificationsReadStateChangedSchemaV11,
    hostNotificationsRemovedSchemaV11,
    hostNotificationsClearedSchemaV11,
    hostNotificationsChannelEmissionSchemaV11,
    hostNotificationsPongSchemaV11,
  ]),
);
export type HostNotificationsSubscribeServerFrameV11 = z.infer<
  typeof hostNotificationsSubscribeServerFrameSchemaV11
>;

/**
 * Feed `@1.2` server frames: every entry-carrying slot widens to
 * `hostNotificationEntrySchemaV22`.
 *
 * `partitionSnapshot` USED to join this union, on the reasoning that `@1.2`
 * was itself the unreleased new minor and could still grow. cli-v1.3.0 shipped
 * `@1.2`, which retired that premise: a released client strict-decodes this
 * union and rejects a frame kind it has never heard of. The variant therefore
 * lives at `@1.3` now (below), and this union is frozen at the shape 1.3.0
 * published.
 *
 * Written out in full for the same reason `@1.1` is: a shipped minor must stay
 * byte-identical forever, so it cannot be a base a later edit silently
 * rewrites.
 */
const hostNotificationsSnapshotSchemaV12 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    attention: z.object({
      entries: z.array(hostNotificationEntrySchemaV22),
      nextCursor: hostNotificationsAttentionCursorSchema.nullable(),
    }),
    recent: z.object({
      entries: z.array(hostNotificationEntrySchemaV22),
      nextCursor: hostNotificationsChronologicalCursorSchema.nullable(),
    }),
    summary: hostNotificationsSummarySchema,
  }),
);
export const hostNotificationsSubscribeServerFrameSchemaV12 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    hostNotificationsSnapshotSchemaV12,
    z.object({
      kind: z.literal("upserted"),
      ...textFrameFields,
      entry: hostNotificationEntrySchemaV22,
      removedIds: nonDuplicateIdArraySchema(0),
      summary: hostNotificationsSummarySchema,
    }),
    z.object({
      kind: z.literal("readStateChanged"),
      ...textFrameFields,
      ids: z.array(z.string()).min(1),
      entityRefs: z.array(hostNotificationsEntityRefSchema),
      readAt: z.number().int().nonnegative().nullable(),
      resolvedAt: z.number().int().nonnegative().nullable(),
      removedIds: nonDuplicateIdArraySchema(0),
      summary: hostNotificationsSummarySchema,
    }),
    z.object({
      kind: z.literal("removed"),
      ...textFrameFields,
      removedIds: nonDuplicateIdArraySchema(1),
      summary: hostNotificationsSummarySchema,
    }),
    z.object({
      kind: z.literal("cleared"),
      ...textFrameFields,
      beforeUpdatedAt: z.number().int().nonnegative(),
      removedIds: nonDuplicateIdArraySchema(0),
      summary: hostNotificationsSummarySchema,
    }),
    z.object({
      kind: z.literal("channelEmission"),
      ...textFrameFields,
      emissionId: z.string(),
      channelId: hostNotificationChannelIdSchema,
      severity: hostNotificationSeveritySchema,
      rows: z.array(hostNotificationEntrySchemaV22).min(1),
      reason: hostNotificationsChannelEmissionReasonSchema,
    }),
    z.object({
      kind: z.literal("pong"),
      ...textFrameFields,
    }),
  ]),
);
export type HostNotificationsSubscribeServerFrameV12 = z.infer<
  typeof hostNotificationsSubscribeServerFrameSchemaV12
>;

/**
 * Feed `@1.3` server frames: `@1.2` plus the `partitionSnapshot` frame.
 *
 * `partitionSnapshot` selects the local durable-home partition. Its inherited
 * attention/recent pages, summaries and cursors are all exact for that lane;
 * `partition` is a selected snapshot variant that supplies the
 * protocol-defined order while retaining every other frame verbatim.
 *
 * This is the SECOND home this variant has had - it was minted on `@1.2` while
 * that minor was still unreleased, and moved up when cli-v1.3.0 shipped `@1.2`.
 * A frame kind is the one growth a released peer cannot absorb: it
 * strict-decodes the union and fails closed on an unknown `kind`, so no
 * amount of optionality on the payload makes adding one to a shipped minor
 * safe. Emitting it is gated on the negotiated minor host-side
 * (`cloud-notification-feed-stream-resolver.ts`), and that gate's floor moves
 * with this number - the two are one fact written twice.
 *
 * Composed from `@1.2`'s options rather than restated: `@1.2` is frozen, so
 * the only direction the coupling can carry a change is the safe one, and
 * "`@1.3` is `@1.2` plus one variant" is then true by construction rather
 * than by review.
 */
/**
 * The first `host.notifications.feed.subscribe` minor whose server union
 * carries `partitionSnapshot`, and therefore the floor the host must clear
 * before emitting one.
 *
 * Exported because the schema and the emission gate are ONE fact, and this
 * variant has now moved minors twice - each time, a gate left behind would
 * have kept emitting the frame to peers whose union no longer had it. Read
 * this rather than restating the number
 * (`local-notifications-view-resolver.ts`).
 */
export const HOST_NOTIFICATIONS_FEED_PARTITION_SNAPSHOT_MINOR = 3;

const hostNotificationsLocalPartitionSnapshotSchemaV13 = lazySchema(() =>
  hostNotificationsSnapshotSchemaV12.extend({
    kind: z.literal("partitionSnapshot"),
    partition: hostNotificationsLocalPartitionSchema,
  }),
);
export const hostNotificationsSubscribeServerFrameSchemaV13 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    hostNotificationsLocalPartitionSnapshotSchemaV13,
    ...hostNotificationsSubscribeServerFrameSchemaV12.options,
  ]),
);
export type HostNotificationsSubscribeServerFrameV13 = z.infer<
  typeof hostNotificationsSubscribeServerFrameSchemaV13
>;

/**
 * Feed `@1.4` server frames: `@1.3`'s frame kinds, every entry-carrying slot
 * widened to `hostNotificationEntrySchemaV23`.
 *
 * Written out in full rather than composed from `@1.3`: every slot that
 * carries an entry changes, so there is nothing of `@1.3` to reuse but the
 * frames with no entry, and a full union is the shape a later freeze of this
 * minor has to keep byte-identical anyway.
 */
const hostNotificationsSnapshotSchemaV14 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    attention: z.object({
      entries: z.array(hostNotificationEntrySchemaV23),
      nextCursor: hostNotificationsAttentionCursorSchema.nullable(),
    }),
    recent: z.object({
      entries: z.array(hostNotificationEntrySchemaV23),
      nextCursor: hostNotificationsChronologicalCursorSchema.nullable(),
    }),
    summary: hostNotificationsSummarySchema,
  }),
);
const hostNotificationsLocalPartitionSnapshotSchemaV14 = lazySchema(() =>
  hostNotificationsSnapshotSchemaV14.extend({
    kind: z.literal("partitionSnapshot"),
    partition: hostNotificationsLocalPartitionSchema,
  }),
);
export const hostNotificationsSubscribeServerFrameSchemaV14 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    hostNotificationsLocalPartitionSnapshotSchemaV14,
    hostNotificationsSnapshotSchemaV14,
    z.object({
      kind: z.literal("upserted"),
      ...textFrameFields,
      entry: hostNotificationEntrySchemaV23,
      removedIds: nonDuplicateIdArraySchema(0),
      summary: hostNotificationsSummarySchema,
    }),
    z.object({
      kind: z.literal("readStateChanged"),
      ...textFrameFields,
      ids: z.array(z.string()).min(1),
      entityRefs: z.array(hostNotificationsEntityRefSchema),
      readAt: z.number().int().nonnegative().nullable(),
      resolvedAt: z.number().int().nonnegative().nullable(),
      removedIds: nonDuplicateIdArraySchema(0),
      summary: hostNotificationsSummarySchema,
    }),
    z.object({
      kind: z.literal("removed"),
      ...textFrameFields,
      removedIds: nonDuplicateIdArraySchema(1),
      summary: hostNotificationsSummarySchema,
    }),
    z.object({
      kind: z.literal("cleared"),
      ...textFrameFields,
      beforeUpdatedAt: z.number().int().nonnegative(),
      removedIds: nonDuplicateIdArraySchema(0),
      summary: hostNotificationsSummarySchema,
    }),
    z.object({
      kind: z.literal("channelEmission"),
      ...textFrameFields,
      emissionId: z.string(),
      channelId: hostNotificationChannelIdSchema,
      severity: hostNotificationSeveritySchema,
      rows: z.array(hostNotificationEntrySchemaV23).min(1),
      reason: hostNotificationsChannelEmissionReasonSchema,
    }),
    z.object({
      kind: z.literal("pong"),
      ...textFrameFields,
    }),
  ]),
);
export type HostNotificationsSubscribeServerFrameV14 = z.infer<
  typeof hostNotificationsSubscribeServerFrameSchemaV14
>;

/**
 * Feed `@1.6` server frames: `@1.4`'s frame kinds, every entry-carrying slot
 * widened to `hostNotificationEntrySchemaV24`. Written out in full for the
 * reason `@1.4` is.
 */
const hostNotificationsSnapshotSchemaV16 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    attention: z.object({
      entries: z.array(hostNotificationEntrySchemaV24),
      nextCursor: hostNotificationsAttentionCursorSchema.nullable(),
    }),
    recent: z.object({
      entries: z.array(hostNotificationEntrySchemaV24),
      nextCursor: hostNotificationsChronologicalCursorSchema.nullable(),
    }),
    summary: hostNotificationsSummarySchema,
  }),
);
const hostNotificationsLocalPartitionSnapshotSchemaV16 = lazySchema(() =>
  hostNotificationsSnapshotSchemaV16.extend({
    kind: z.literal("partitionSnapshot"),
    partition: hostNotificationsLocalPartitionSchema,
  }),
);
export const hostNotificationsSubscribeServerFrameSchemaV16 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    hostNotificationsLocalPartitionSnapshotSchemaV16,
    hostNotificationsSnapshotSchemaV16,
    z.object({
      kind: z.literal("upserted"),
      ...textFrameFields,
      entry: hostNotificationEntrySchemaV24,
      removedIds: nonDuplicateIdArraySchema(0),
      summary: hostNotificationsSummarySchema,
    }),
    z.object({
      kind: z.literal("readStateChanged"),
      ...textFrameFields,
      ids: z.array(z.string()).min(1),
      entityRefs: z.array(hostNotificationsEntityRefSchema),
      readAt: z.number().int().nonnegative().nullable(),
      resolvedAt: z.number().int().nonnegative().nullable(),
      removedIds: nonDuplicateIdArraySchema(0),
      summary: hostNotificationsSummarySchema,
    }),
    z.object({
      kind: z.literal("removed"),
      ...textFrameFields,
      removedIds: nonDuplicateIdArraySchema(1),
      summary: hostNotificationsSummarySchema,
    }),
    z.object({
      kind: z.literal("cleared"),
      ...textFrameFields,
      beforeUpdatedAt: z.number().int().nonnegative(),
      removedIds: nonDuplicateIdArraySchema(0),
      summary: hostNotificationsSummarySchema,
    }),
    z.object({
      kind: z.literal("channelEmission"),
      ...textFrameFields,
      emissionId: z.string(),
      channelId: hostNotificationChannelIdSchema,
      severity: hostNotificationSeveritySchema,
      rows: z.array(hostNotificationEntrySchemaV24).min(1),
      reason: hostNotificationsChannelEmissionReasonSchema,
    }),
    z.object({
      kind: z.literal("pong"),
      ...textFrameFields,
    }),
  ]),
);
export type HostNotificationsSubscribeServerFrameV16 = z.infer<
  typeof hostNotificationsSubscribeServerFrameSchemaV16
>;

const hostNotificationsSnapshotSchemaV17 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    attention: z.object({
      entries: z.array(hostNotificationEntrySchemaV26),
      nextCursor: hostNotificationsAttentionCursorSchema.nullable(),
    }),
    recent: z.object({
      entries: z.array(hostNotificationEntrySchemaV26),
      nextCursor: hostNotificationsChronologicalCursorSchema.nullable(),
    }),
    summary: hostNotificationsSummarySchema,
  }),
);
const hostNotificationsLocalPartitionSnapshotSchemaV17 = lazySchema(() =>
  hostNotificationsSnapshotSchemaV17.extend({
    kind: z.literal("partitionSnapshot"),
    partition: hostNotificationsLocalPartitionSchema,
  }),
);
export const hostNotificationsSubscribeServerFrameSchemaV17 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    hostNotificationsLocalPartitionSnapshotSchemaV17,
    hostNotificationsSnapshotSchemaV17,
    z.object({
      kind: z.literal("upserted"),
      ...textFrameFields,
      entry: hostNotificationEntrySchemaV26,
      removedIds: nonDuplicateIdArraySchema(0),
      summary: hostNotificationsSummarySchema,
    }),
    z.object({
      kind: z.literal("readStateChanged"),
      ...textFrameFields,
      ids: z.array(z.string()).min(1),
      entityRefs: z.array(hostNotificationsEntityRefSchema),
      readAt: z.number().int().nonnegative().nullable(),
      resolvedAt: z.number().int().nonnegative().nullable(),
      removedIds: nonDuplicateIdArraySchema(0),
      summary: hostNotificationsSummarySchema,
    }),
    z.object({
      kind: z.literal("removed"),
      ...textFrameFields,
      removedIds: nonDuplicateIdArraySchema(1),
      summary: hostNotificationsSummarySchema,
    }),
    z.object({
      kind: z.literal("cleared"),
      ...textFrameFields,
      beforeUpdatedAt: z.number().int().nonnegative(),
      removedIds: nonDuplicateIdArraySchema(0),
      summary: hostNotificationsSummarySchema,
    }),
    z.object({
      kind: z.literal("channelEmission"),
      ...textFrameFields,
      emissionId: z.string(),
      channelId: hostNotificationChannelIdSchema,
      severity: hostNotificationSeveritySchema,
      rows: z.array(hostNotificationEntrySchemaV26).min(1),
      reason: hostNotificationsChannelEmissionReasonSchema,
    }),
    z.object({
      kind: z.literal("pong"),
      ...textFrameFields,
    }),
  ]),
);
export type HostNotificationsSubscribeServerFrameV17 = z.infer<
  typeof hostNotificationsSubscribeServerFrameSchemaV17
>;

const hostNotificationsSnapshotSchemaV18 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    attention: z.object({
      entries: z.array(hostNotificationEntrySchemaV27),
      nextCursor: hostNotificationsAttentionCursorSchema.nullable(),
    }),
    recent: z.object({
      entries: z.array(hostNotificationEntrySchemaV27),
      nextCursor: hostNotificationsChronologicalCursorSchema.nullable(),
    }),
    summary: hostNotificationsSummarySchema,
  }),
);
const hostNotificationsLocalPartitionSnapshotSchemaV18 = lazySchema(() =>
  hostNotificationsSnapshotSchemaV18.extend({
    kind: z.literal("partitionSnapshot"),
    partition: hostNotificationsLocalPartitionSchema,
  }),
);
export const hostNotificationsSubscribeServerFrameSchemaV18 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    hostNotificationsLocalPartitionSnapshotSchemaV18,
    hostNotificationsSnapshotSchemaV18,
    z.object({
      kind: z.literal("upserted"),
      ...textFrameFields,
      entry: hostNotificationEntrySchemaV27,
      removedIds: nonDuplicateIdArraySchema(0),
      summary: hostNotificationsSummarySchema,
    }),
    z.object({
      kind: z.literal("readStateChanged"),
      ...textFrameFields,
      ids: z.array(z.string()).min(1),
      entityRefs: z.array(hostNotificationsEntityRefSchema),
      readAt: z.number().int().nonnegative().nullable(),
      resolvedAt: z.number().int().nonnegative().nullable(),
      removedIds: nonDuplicateIdArraySchema(0),
      summary: hostNotificationsSummarySchema,
    }),
    z.object({
      kind: z.literal("removed"),
      ...textFrameFields,
      removedIds: nonDuplicateIdArraySchema(1),
      summary: hostNotificationsSummarySchema,
    }),
    z.object({
      kind: z.literal("cleared"),
      ...textFrameFields,
      beforeUpdatedAt: z.number().int().nonnegative(),
      removedIds: nonDuplicateIdArraySchema(0),
      summary: hostNotificationsSummarySchema,
    }),
    z.object({
      kind: z.literal("channelEmission"),
      ...textFrameFields,
      emissionId: z.string(),
      channelId: hostNotificationChannelIdSchema,
      severity: hostNotificationSeveritySchema,
      rows: z.array(hostNotificationEntrySchemaV27).min(1),
      reason: hostNotificationsChannelEmissionReasonSchema,
    }),
    z.object({
      kind: z.literal("pong"),
      ...textFrameFields,
    }),
  ]),
);
export type HostNotificationsSubscribeServerFrameV18 = z.infer<
  typeof hostNotificationsSubscribeServerFrameSchemaV18
>;

export const hostNotificationsSubscribeClientFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("ping"),
      ...textFrameFields,
    }),
    z.object({
      kind: z.literal("presence"),
      ...textFrameFields,
      windowId: z.string(),
      focused: z.boolean(),
      entity: hostNotificationsPresenceEntitySchema.nullable(),
      at: z.number().int().nonnegative(),
    }),
  ]),
);
export type HostNotificationsSubscribeClientFrame = z.infer<
  typeof hostNotificationsSubscribeClientFrameSchema
>;

/**
 * `host.notifications.feed.subscribe@1.5` client frames: `@1.4`'s, plus
 * `cloudLanePresence`. A client whose cloud notification lane is served by
 * a peer other than this host (the server pool) tells the host whether that
 * lane is delivering, so the host's local view serves the empty partition
 * only while some lane really carries the user's cloud rows. Sent on change
 * and on subscribe; a host that never receives one keeps its own answer.
 */
export const hostNotificationsSubscribeClientFrameSchemaV15 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("ping"), ...textFrameFields }),
    z.object({
      kind: z.literal("presence"),
      ...textFrameFields,
      windowId: z.string(),
      focused: z.boolean(),
      entity: hostNotificationsPresenceEntitySchema.nullable(),
      at: z.number().int().nonnegative(),
    }),
    z.object({
      kind: z.literal("cloudLanePresence"),
      ...textFrameFields,
      serving: z.boolean(),
    }),
  ]),
);
export type HostNotificationsSubscribeClientFrameV15 = z.infer<
  typeof hostNotificationsSubscribeClientFrameSchemaV15
>;

/**
 * The first `host.notifications.feed.subscribe` minor that carries
 * `cloudLanePresence.copyVersion` and the `copyDelta` server frame. The host
 * emits `copyDelta` only to a stream negotiated at or above it; read this
 * rather than restating the number.
 */
export const HOST_NOTIFICATIONS_FEED_COPY_DELTA_MINOR = 9;

/** A feed version from the user's cloud `feed_version` counter. */
const hostNotificationsCopyVersionSchema = lazySchema(() =>
  z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
);

/**
 * `host.notifications.feed.subscribe@1.9` client frames: `@1.5`'s, with
 * `cloudLanePresence.copyVersion`, the feed version of the cloud copy the
 * client shows (`null` when it shows none). While the lane does not serve, a
 * stream that reports a non-null `copyVersion` is served `copyDelta` in place
 * of the complete projection.
 *
 * `serving` may be `null` here (never before `@1.9`): the client has no lane
 * of its own to report (a build without a server pool), so the host observes
 * the lane itself and decides by its own relay, as for a stream that sends no
 * `cloudLanePresence`. `copyVersion` still carries the copy's version.
 */
export const hostNotificationsSubscribeClientFrameSchemaV19 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("ping"), ...textFrameFields }),
    z.object({
      kind: z.literal("presence"),
      ...textFrameFields,
      windowId: z.string(),
      focused: z.boolean(),
      entity: hostNotificationsPresenceEntitySchema.nullable(),
      at: z.number().int().nonnegative(),
    }),
    z.object({
      kind: z.literal("cloudLanePresence"),
      ...textFrameFields,
      serving: z.boolean().nullable(),
      copyVersion: hostNotificationsCopyVersionSchema.nullable(),
    }),
  ]),
);
export type HostNotificationsSubscribeClientFrameV19 = z.infer<
  typeof hostNotificationsSubscribeClientFrameSchemaV19
>;

/**
 * A `@1.9` stream's cloud-lane report, as its open request carries it: the
 * fields of the `cloudLanePresence` client frame.
 */
export const hostNotificationsCloudLanePresenceSchemaV19 = lazySchema(() =>
  z.object({
    serving: z.boolean().nullable(),
    copyVersion: hostNotificationsCopyVersionSchema.nullable(),
  }),
);
export type HostNotificationsCloudLanePresenceV19 = z.infer<
  typeof hostNotificationsCloudLanePresenceSchemaV19
>;

/**
 * `host.notifications.feed.subscribe@1.9`'s open request: the earlier one,
 * plus the client's cloud-lane report as it stands at open
 * (`cloudLanePresence`, `null` when it has none to make). The host takes it
 * before the stream joins the person's lane answer, so a delta reader is one
 * from its first moment rather than from its first frame; the client still
 * sends the frame whenever its report changes.
 */
export const hostNotificationsSubscribeOpenRequestSchemaV19 = lazySchema(() =>
  z.object({
    initialAttentionLimit: z.number().int().min(1).max(500),
    initialRecentLimit: z.number().int().min(1).max(500),
    cloudLanePresence: hostNotificationsCloudLanePresenceSchemaV19.nullable(),
  }),
);
export type HostNotificationsSubscribeOpenRequestV19 = z.infer<
  typeof hostNotificationsSubscribeOpenRequestSchemaV19
>;

/** Marker news for a row the reader's copy may hold. `entryId` is the cloud
 * entry id, the copy's `entryId`. */
const hostNotificationsCopyDeltaPatchSchemaV19 = lazySchema(() =>
  z.object({
    entryId: hostNotificationEntryBaseFields.id,
    readAt: hostNotificationEntryBaseFields.readAt,
    resolvedAt: z.number().int().nonnegative().nullable(),
  }),
);

/**
 * What differs between the host's rows and the reader's copy at
 * `copyVersion`:
 * - `rows` are entries the copy cannot hold; the client adds them. Their `id`
 *   is the local wire id, as in every other local frame, so the client never
 *   joins a row to the copy by id;
 * - `patches` carry markers for rows the copy may hold; the client applies
 *   one only to an id its copy holds and never adds a row from it;
 * - `hiddenIds` name every copy row to drop; an id the copy lacks is a no-op.
 *
 * `hiddenIds` and `patches[].entryId` are cloud entry ids (the copy's
 * `entryId`), not local wire ids.
 *
 * Sent as the `copyDelta` frame of `feed.subscribe@1.9`, whole on every
 * change, by every host the reader opens that stream to: each host's frame
 * speaks for its own origin's rows.
 */
export const hostNotificationsCopyDeltaFrameSchemaV19 = lazySchema(() =>
  z.object({
    kind: z.literal("copyDelta"),
    ...textFrameFields,
    rows: z.array(hostNotificationEntrySchemaV27),
    patches: z.array(hostNotificationsCopyDeltaPatchSchemaV19),
    hiddenIds: nonDuplicateIdArraySchema(0),
    copyVersion: hostNotificationsCopyVersionSchema,
  }),
);
export type HostNotificationsCopyDeltaFrameV19 = z.infer<
  typeof hostNotificationsCopyDeltaFrameSchemaV19
>;

export const hostNotificationsSubscribeServerFrameSchemaV19 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...hostNotificationsSubscribeServerFrameSchemaV18.options,
    hostNotificationsCopyDeltaFrameSchemaV19,
  ]),
);
export type HostNotificationsSubscribeServerFrameV19 = z.infer<
  typeof hostNotificationsSubscribeServerFrameSchemaV19
>;

/**
 * The first `host.notifications.feed.subscribe` minor whose summaries carry
 * `bySeverity`, and therefore the floor the host must clear before sending
 * one. A literal: it names the minor the breakdown arrived on, and must not
 * slide up with the registry's latest.
 */
export const HOST_NOTIFICATIONS_FEED_SEVERITY_SUMMARY_MINOR = 10;

/**
 * Feed `@1.10` server frames: `@1.9`'s frame kinds and entry union, every
 * summary slot widened to `hostNotificationsSummarySchemaV110`. Written out
 * in full for the reason `@1.4` is.
 */
const hostNotificationsSnapshotSchemaV110 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    attention: z.object({
      entries: z.array(hostNotificationEntrySchemaV27),
      nextCursor: hostNotificationsAttentionCursorSchema.nullable(),
    }),
    recent: z.object({
      entries: z.array(hostNotificationEntrySchemaV27),
      nextCursor: hostNotificationsChronologicalCursorSchema.nullable(),
    }),
    summary: hostNotificationsSummarySchemaV110,
  }),
);
const hostNotificationsLocalPartitionSnapshotSchemaV110 = lazySchema(() =>
  hostNotificationsSnapshotSchemaV110.extend({
    kind: z.literal("partitionSnapshot"),
    partition: hostNotificationsLocalPartitionSchema,
  }),
);
export const hostNotificationsSubscribeServerFrameSchemaV110 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    hostNotificationsLocalPartitionSnapshotSchemaV110,
    hostNotificationsSnapshotSchemaV110,
    z.object({
      kind: z.literal("upserted"),
      ...textFrameFields,
      entry: hostNotificationEntrySchemaV27,
      removedIds: nonDuplicateIdArraySchema(0),
      summary: hostNotificationsSummarySchemaV110,
    }),
    z.object({
      kind: z.literal("readStateChanged"),
      ...textFrameFields,
      ids: z.array(z.string()).min(1),
      entityRefs: z.array(hostNotificationsEntityRefSchema),
      readAt: z.number().int().nonnegative().nullable(),
      resolvedAt: z.number().int().nonnegative().nullable(),
      removedIds: nonDuplicateIdArraySchema(0),
      summary: hostNotificationsSummarySchemaV110,
    }),
    z.object({
      kind: z.literal("removed"),
      ...textFrameFields,
      removedIds: nonDuplicateIdArraySchema(1),
      summary: hostNotificationsSummarySchemaV110,
    }),
    z.object({
      kind: z.literal("cleared"),
      ...textFrameFields,
      beforeUpdatedAt: z.number().int().nonnegative(),
      removedIds: nonDuplicateIdArraySchema(0),
      summary: hostNotificationsSummarySchemaV110,
    }),
    z.object({
      kind: z.literal("channelEmission"),
      ...textFrameFields,
      emissionId: z.string(),
      channelId: hostNotificationChannelIdSchema,
      severity: hostNotificationSeveritySchema,
      rows: z.array(hostNotificationEntrySchemaV27).min(1),
      reason: hostNotificationsChannelEmissionReasonSchema,
    }),
    z.object({
      kind: z.literal("pong"),
      ...textFrameFields,
    }),
    hostNotificationsCopyDeltaFrameSchemaV19,
  ]),
);
export type HostNotificationsSubscribeServerFrameV110 = z.infer<
  typeof hostNotificationsSubscribeServerFrameSchemaV110
>;

/**
 * Feed `@1.11` server frames: `@1.10`'s frame kinds and summaries, every entry
 * slot widened to `hostNotificationEntrySchemaV28` (`request.opened`). Written
 * out in full for the reason `@1.4` is.
 */
const hostNotificationsSnapshotSchemaV111 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    attention: z.object({
      entries: z.array(hostNotificationEntrySchemaV28),
      nextCursor: hostNotificationsAttentionCursorSchema.nullable(),
    }),
    recent: z.object({
      entries: z.array(hostNotificationEntrySchemaV28),
      nextCursor: hostNotificationsChronologicalCursorSchema.nullable(),
    }),
    summary: hostNotificationsSummarySchemaV110,
  }),
);
const hostNotificationsLocalPartitionSnapshotSchemaV111 = lazySchema(() =>
  hostNotificationsSnapshotSchemaV111.extend({
    kind: z.literal("partitionSnapshot"),
    partition: hostNotificationsLocalPartitionSchema,
  }),
);
export const hostNotificationsSubscribeServerFrameSchemaV111 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    hostNotificationsLocalPartitionSnapshotSchemaV111,
    hostNotificationsSnapshotSchemaV111,
    z.object({
      kind: z.literal("upserted"),
      ...textFrameFields,
      entry: hostNotificationEntrySchemaV28,
      removedIds: nonDuplicateIdArraySchema(0),
      summary: hostNotificationsSummarySchemaV110,
    }),
    z.object({
      kind: z.literal("readStateChanged"),
      ...textFrameFields,
      ids: z.array(z.string()).min(1),
      entityRefs: z.array(hostNotificationsEntityRefSchema),
      readAt: z.number().int().nonnegative().nullable(),
      resolvedAt: z.number().int().nonnegative().nullable(),
      removedIds: nonDuplicateIdArraySchema(0),
      summary: hostNotificationsSummarySchemaV110,
    }),
    z.object({
      kind: z.literal("removed"),
      ...textFrameFields,
      removedIds: nonDuplicateIdArraySchema(1),
      summary: hostNotificationsSummarySchemaV110,
    }),
    z.object({
      kind: z.literal("cleared"),
      ...textFrameFields,
      beforeUpdatedAt: z.number().int().nonnegative(),
      removedIds: nonDuplicateIdArraySchema(0),
      summary: hostNotificationsSummarySchemaV110,
    }),
    z.object({
      kind: z.literal("channelEmission"),
      ...textFrameFields,
      emissionId: z.string(),
      channelId: hostNotificationChannelIdSchema,
      severity: hostNotificationSeveritySchema,
      rows: z.array(hostNotificationEntrySchemaV28).min(1),
      reason: hostNotificationsChannelEmissionReasonSchema,
    }),
    z.object({
      kind: z.literal("pong"),
      ...textFrameFields,
    }),
    hostNotificationsCopyDeltaFrameSchemaV19.extend({
      rows: z.array(hostNotificationEntrySchemaV28),
    }),
  ]),
);
export type HostNotificationsSubscribeServerFrameV111 = z.infer<
  typeof hostNotificationsSubscribeServerFrameSchemaV111
>;

/**
 * Feed `@1.12` server frames: `@1.11`'s frame kinds and summaries, every entry
 * slot widened to `hostNotificationEntrySchemaV29` (`bot.service`,
 * `bot.told`). Written out in full for the reason `@1.4` is.
 */
const hostNotificationsSnapshotSchemaV112 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    attention: z.object({
      entries: z.array(hostNotificationEntrySchemaV29),
      nextCursor: hostNotificationsAttentionCursorSchema.nullable(),
    }),
    recent: z.object({
      entries: z.array(hostNotificationEntrySchemaV29),
      nextCursor: hostNotificationsChronologicalCursorSchema.nullable(),
    }),
    summary: hostNotificationsSummarySchemaV110,
  }),
);
const hostNotificationsLocalPartitionSnapshotSchemaV112 = lazySchema(() =>
  hostNotificationsSnapshotSchemaV112.extend({
    kind: z.literal("partitionSnapshot"),
    partition: hostNotificationsLocalPartitionSchema,
  }),
);
export const hostNotificationsSubscribeServerFrameSchemaV112 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    hostNotificationsLocalPartitionSnapshotSchemaV112,
    hostNotificationsSnapshotSchemaV112,
    z.object({
      kind: z.literal("upserted"),
      ...textFrameFields,
      entry: hostNotificationEntrySchemaV29,
      removedIds: nonDuplicateIdArraySchema(0),
      summary: hostNotificationsSummarySchemaV110,
    }),
    z.object({
      kind: z.literal("readStateChanged"),
      ...textFrameFields,
      ids: z.array(z.string()).min(1),
      entityRefs: z.array(hostNotificationsEntityRefSchema),
      readAt: z.number().int().nonnegative().nullable(),
      resolvedAt: z.number().int().nonnegative().nullable(),
      removedIds: nonDuplicateIdArraySchema(0),
      summary: hostNotificationsSummarySchemaV110,
    }),
    z.object({
      kind: z.literal("removed"),
      ...textFrameFields,
      removedIds: nonDuplicateIdArraySchema(1),
      summary: hostNotificationsSummarySchemaV110,
    }),
    z.object({
      kind: z.literal("cleared"),
      ...textFrameFields,
      beforeUpdatedAt: z.number().int().nonnegative(),
      removedIds: nonDuplicateIdArraySchema(0),
      summary: hostNotificationsSummarySchemaV110,
    }),
    z.object({
      kind: z.literal("channelEmission"),
      ...textFrameFields,
      emissionId: z.string(),
      channelId: hostNotificationChannelIdSchema,
      severity: hostNotificationSeveritySchema,
      rows: z.array(hostNotificationEntrySchemaV29).min(1),
      reason: hostNotificationsChannelEmissionReasonSchema,
    }),
    z.object({
      kind: z.literal("pong"),
      ...textFrameFields,
    }),
    hostNotificationsCopyDeltaFrameSchemaV19.extend({
      rows: z.array(hostNotificationEntrySchemaV29),
    }),
  ]),
);
export type HostNotificationsSubscribeServerFrameV112 = z.infer<
  typeof hostNotificationsSubscribeServerFrameSchemaV112
>;

/** Released `indicatorState@1.0` entity flags. FROZEN. */
export const hostNotificationsIndicatorStateSchemaV10 = lazySchema(() =>
  z.object({
    pendingApproval: z.boolean(),
    pendingInterview: z.boolean(),
    unreadFailure: z.boolean(),
    unreadDone: z.boolean(),
  }),
);
export type HostNotificationsIndicatorStateV10 = z.infer<
  typeof hostNotificationsIndicatorStateSchemaV10
>;

/**
 * Released `indicatorState@1.1` entity flags: pending fork truth is
 * independent of feed read state. FROZEN.
 */
export const hostNotificationsIndicatorStateSchemaV11 = lazySchema(() =>
  hostNotificationsIndicatorStateSchemaV10.extend({
    pendingFork: z.boolean(),
  }),
);
export type HostNotificationsIndicatorStateV11 = z.infer<
  typeof hostNotificationsIndicatorStateSchemaV11
>;

/**
 * Released `indicatorState@1.2` entity flags: how many of the entity's visible
 * notifications are unread and cleared by reading it (prompts, failures and
 * completions; an informational row is neither), beside the flags. `null` only
 * when an `@1.1` host answered, which did not count: a client keeps the flags
 * then. FROZEN.
 */
export const hostNotificationsIndicatorStateSchemaV12 = lazySchema(() =>
  hostNotificationsIndicatorStateSchemaV11.extend({
    unreadCount: z.number().int().nonnegative().nullable(),
  }),
);
export type HostNotificationsIndicatorStateV12 = z.infer<
  typeof hostNotificationsIndicatorStateSchemaV12
>;

/**
 * `indicatorState@1.3`: whether, of the unread rows that light `unreadDone`,
 * at least one is not a reply its sender marked `skippable`. A row without a
 * mark counts as worth reading. `null` only when an `@1.2` host answered,
 * which did not say: a client goes by `unreadDone` then.
 */
export const hostNotificationsIndicatorStateSchema = lazySchema(() =>
  hostNotificationsIndicatorStateSchemaV12.extend({
    unreadWorthReading: z.boolean().nullable(),
  }),
);
export type HostNotificationsIndicatorState = z.infer<
  typeof hostNotificationsIndicatorStateSchema
>;

export const hostNotificationsIndicatorStateRequestSchema = lazySchema(() =>
  z.object({
    epicIds: z.array(z.string()).max(HOST_NOTIFICATIONS_INDICATOR_BATCH_CAP),
    chatIds: z.array(z.string()).max(HOST_NOTIFICATIONS_INDICATOR_BATCH_CAP),
  }),
);
export type HostNotificationsIndicatorStateRequest = z.infer<
  typeof hostNotificationsIndicatorStateRequestSchema
>;

/**
 * `@1.1`: select the local durable-home projection and supply the parent epic
 * for chat-only callers. A chat id is not itself a durable-home key, so this
 * mapping is required for exact local-plane indicator filtering.
 */
export const hostNotificationsIndicatorStateRequestSchemaV11 = lazySchema(() =>
  hostNotificationsIndicatorStateRequestSchema.extend({
    home: z.literal("local").optional(),
    chatEpicIds: z.record(z.string(), z.string()).optional(),
  }),
);
export type HostNotificationsIndicatorStateRequestV11 = z.infer<
  typeof hostNotificationsIndicatorStateRequestSchemaV11
>;

/** Released `indicatorState@1.0` response. FROZEN. */
export const hostNotificationsIndicatorStateResponseSchemaV10 = lazySchema(() =>
  z.object({
    epics: z.record(z.string(), hostNotificationsIndicatorStateSchemaV10),
    chats: z.record(z.string(), hostNotificationsIndicatorStateSchemaV10),
  }),
);
export type HostNotificationsIndicatorStateResponseV10 = z.infer<
  typeof hostNotificationsIndicatorStateResponseSchemaV10
>;

/** Released `indicatorState@1.1` response. FROZEN. */
export const hostNotificationsIndicatorStateResponseSchemaV11 = lazySchema(() =>
  z.object({
    epics: z.record(z.string(), hostNotificationsIndicatorStateSchemaV11),
    chats: z.record(z.string(), hostNotificationsIndicatorStateSchemaV11),
  }),
);
export type HostNotificationsIndicatorStateResponseV11 = z.infer<
  typeof hostNotificationsIndicatorStateResponseSchemaV11
>;

/**
 * Released `indicatorState@1.2` response. It also says whether the answer is
 * the host's whole origin (`complete: true`), or the empty local partition it
 * serves while its cloud lane carries its rows (`false`). `null` only when an
 * `@1.1` host answered, which did not say: a client keeps what the cloud lane
 * told it then. FROZEN.
 */
export const hostNotificationsIndicatorStateResponseSchemaV12 = lazySchema(() =>
  z.object({
    epics: z.record(z.string(), hostNotificationsIndicatorStateSchemaV12),
    chats: z.record(z.string(), hostNotificationsIndicatorStateSchemaV12),
    complete: z.boolean().nullable(),
  }),
);
export type HostNotificationsIndicatorStateResponseV12 = z.infer<
  typeof hostNotificationsIndicatorStateResponseSchemaV12
>;

/** `@1.3`: `@1.2`'s answer with each entity's `unreadWorthReading`. */
export const hostNotificationsIndicatorStateResponseSchema = lazySchema(() =>
  z.object({
    epics: z.record(z.string(), hostNotificationsIndicatorStateSchema),
    chats: z.record(z.string(), hostNotificationsIndicatorStateSchema),
    complete: z.boolean().nullable(),
  }),
);
export type HostNotificationsIndicatorStateResponse = z.infer<
  typeof hostNotificationsIndicatorStateResponseSchema
>;

export const hostNotificationsListV10 = defineRpcContract({
  method: "host.notifications.list",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostNotificationsListRequestSchemaV10,
  responseSchema: hostNotificationsListResponseSchemaV10,
});

export const hostNotificationsListV20 = defineRpcContract({
  method: "host.notifications.list",
  schemaVersion: { major: 2, minor: 0 } as const,
  requestSchema: hostNotificationsListRequestSchema,
  responseSchema: hostNotificationsListResponseSchema,
});

export const hostNotificationsListV21 = defineRpcContract({
  method: "host.notifications.list",
  schemaVersion: { major: 2, minor: 1 } as const,
  requestSchema: hostNotificationsListRequestSchema,
  responseSchema: hostNotificationsListResponseSchemaV21,
});

/**
 * `@2.2` carries BOTH of the bumps that landed on this minor independently:
 * the durable-home request variants (one branch) and the response entry union
 * widened with `browser.human.needed` (the other). Two `@2.2` definitions of
 * one method cannot both be registered, and picking one would silently drop
 * the other's shape from the wire - the same merge rule `indicatorState@1.1`
 * below records. Joining an unreleased minor is what makes this legal; see
 * the `@2.2` entry-union note for why a SHIPPED minor could take neither bump.
 */
export const hostNotificationsListV22 = defineRpcContract({
  method: "host.notifications.list",
  schemaVersion: { major: 2, minor: 2 } as const,
  requestSchema: hostNotificationsListRequestSchemaV22,
  responseSchema: hostNotificationsListResponseSchemaV22,
});

/**
 * `@2.3` keeps the released `@2.2` request and uses a new response minor
 * for {@link hostNotificationEntrySchemaV23}.
 */
export const hostNotificationsListV23 = defineRpcContract({
  method: "host.notifications.list",
  schemaVersion: { major: 2, minor: 3 } as const,
  requestSchema: hostNotificationsListRequestSchemaV22,
  responseSchema: hostNotificationsListResponseSchemaV23,
});

/**
 * `@2.4`: the response entry union widened with the five
 * environments-redesign arms. Its own minor because `@2.3` is on staging; the
 * request is `@2.2`'s unchanged.
 */
export const hostNotificationsListV24 = defineRpcContract({
  method: "host.notifications.list",
  schemaVersion: { major: 2, minor: 4 } as const,
  requestSchema: hostNotificationsListRequestSchemaV22,
  responseSchema: hostNotificationsListResponseSchemaV24,
});

export const hostNotificationsListV25 = defineRpcContract({
  method: "host.notifications.list",
  schemaVersion: { major: 2, minor: 5 } as const,
  requestSchema: hostNotificationsListRequestSchemaV22,
  responseSchema: hostNotificationsListResponseSchemaV25,
});

export const hostNotificationsListV26 = defineRpcContract({
  method: "host.notifications.list",
  schemaVersion: { major: 2, minor: 6 } as const,
  requestSchema: hostNotificationsListRequestSchemaV22,
  responseSchema: hostNotificationsListResponseSchemaV26,
});

export const hostNotificationsListV27 = defineRpcContract({
  method: "host.notifications.list",
  schemaVersion: { major: 2, minor: 7 } as const,
  requestSchema: hostNotificationsListRequestSchemaV22,
  responseSchema: hostNotificationsListResponseSchemaV27,
});

export const hostNotificationsListV28 = defineRpcContract({
  method: "host.notifications.list",
  schemaVersion: { major: 2, minor: 8 } as const,
  requestSchema: hostNotificationsListRequestSchemaV22,
  responseSchema: hostNotificationsListResponseSchemaV28,
});

export const hostNotificationsListUpgradeV10ToV20 = defineUpgradePath<
  typeof hostNotificationsListV10,
  typeof hostNotificationsListV20
>({
  from: hostNotificationsListV10.schemaVersion,
  to: hostNotificationsListV20.schemaVersion,
  upgradeRequest: (request) => ({
    filter: request.filter === "all" ? "recent" : "unreadRecent",
    limit: request.limit,
    ...(request.cursor === undefined
      ? {}
      : { cursor: { kind: "chronological" as const, ...request.cursor } }),
  }),
  upgradeResponse: (response) => ({
    entries: response.entries,
    nextCursor:
      response.nextCursor === null
        ? null
        : { kind: "chronological" as const, ...response.nextCursor },
  }),
});

/**
 * Request-identical, response-widening. The `@2.0` entry union is a strict
 * subset of `@2.1`'s, so every `@2.0` response is already a valid `@2.1` one.
 */
export const hostNotificationsListUpgradeV20ToV21 = defineUpgradePath<
  typeof hostNotificationsListV20,
  typeof hostNotificationsListV21
>({
  from: hostNotificationsListV20.schemaVersion,
  to: hostNotificationsListV21.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/**
 * Additive on both axes: every `@2.1` request variant is kept verbatim (the
 * local-home selector arrives as NEW union variants only, so an old caller's
 * request parses unchanged), and the response widens exactly like
 * `@2.0` -> `@2.1`.
 */
export const hostNotificationsListUpgradeV21ToV22 = defineUpgradePath<
  typeof hostNotificationsListV21,
  typeof hostNotificationsListV22
>({
  from: hostNotificationsListV21.schemaVersion,
  to: hostNotificationsListV22.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const hostNotificationsListUpgradeV22ToV23 = defineUpgradePath<
  typeof hostNotificationsListV22,
  typeof hostNotificationsListV23
>({
  from: hostNotificationsListV22.schemaVersion,
  to: hostNotificationsListV23.schemaVersion,
  // A `@2.2` response is a valid `@2.3` response: the union only gains arms.
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const hostNotificationsListUpgradeV23ToV24 = defineUpgradePath<
  typeof hostNotificationsListV23,
  typeof hostNotificationsListV24
>({
  from: hostNotificationsListV23.schemaVersion,
  to: hostNotificationsListV24.schemaVersion,
  // A `@2.3` response is a valid `@2.4` response: the union only gains arms.
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const hostNotificationsListUpgradeV24ToV25 = defineUpgradePath<
  typeof hostNotificationsListV24,
  typeof hostNotificationsListV25
>({
  from: hostNotificationsListV24.schemaVersion,
  to: hostNotificationsListV25.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/**
 * A released v1 host has no durable-home selector, so the exact local
 * partition has no representation below `@2.2`.
 *
 * REFUSED rather than discarded, exactly as the `attention` projection is
 * below. Stripping `home` answers a request for ONE partition with the
 * whole-origin rows and the whole-origin cursor, and the caller that asked for
 * a partition is by construction merging it with a cloud lane - so the
 * cloud-homed rows come back twice, and every subsequent page or mutation is
 * scoped to a set the caller never asked for. A short-circuit the caller can
 * see beats a plausible answer it cannot distinguish from the real one.
 */
export const hostNotificationsListDowngradeV24ToV10 = defineDowngradePath<
  typeof hostNotificationsListV24,
  typeof hostNotificationsListV10
>({
  from: hostNotificationsListV24.schemaVersion,
  to: hostNotificationsListV10.schemaVersion,
  downgradeRequest: (request) => {
    if ("home" in request) {
      return {
        ok: false,
        error: {
          code: "DOWNGRADE_UNSUPPORTED",
          message:
            "The local durable-home projection has no representation in host.notifications.list@1.0",
        },
      };
    }
    if (request.filter === "attention") {
      return {
        ok: false,
        error: {
          code: "DOWNGRADE_UNSUPPORTED",
          message:
            "The attention projection has no representation in host.notifications.list@1.0",
        },
      };
    }
    const { cursor, ...rest } = request;
    return {
      ok: true,
      value: {
        ...rest,
        filter:
          request.filter === "recent" ? ("all" as const) : ("unread" as const),
        ...(cursor === undefined
          ? {}
          : { cursor: { updatedAt: cursor.updatedAt, id: cursor.id } }),
      },
    };
  },
  // `entries` is narrowed rather than passed through. A major-1 caller's rows
  // are already excluded inside SQL - the projection, not this bridge, is what
  // keeps pages, cursors, and summaries consistent - so this filter is dead
  // code in practice. It exists because the bridge must be TOTAL over its
  // declared input: if a future read path ever forgets the projection, a
  // short page beats an unrepresentable arm reaching a v1.1.7 client.
  downgradeResponse: (response) => ({
    ok: true,
    value: {
      entries: response.entries.filter(isReleasedHostNotificationEntry),
      nextCursor:
        response.nextCursor === null
          ? null
          : {
              updatedAt: response.nextCursor.updatedAt,
              id: response.nextCursor.id,
            },
    },
  }),
});

export const hostNotificationsListDowngradeV25ToV10 = defineDowngradePath<
  typeof hostNotificationsListV25,
  typeof hostNotificationsListV10
>({
  from: hostNotificationsListV25.schemaVersion,
  to: hostNotificationsListV10.schemaVersion,
  downgradeRequest: (request) => {
    if ("home" in request) {
      return {
        ok: false,
        error: {
          code: "DOWNGRADE_UNSUPPORTED",
          message:
            "The local durable-home projection has no representation in host.notifications.list@1.0",
        },
      };
    }
    if (request.filter === "attention") {
      return {
        ok: false,
        error: {
          code: "DOWNGRADE_UNSUPPORTED",
          message:
            "The attention projection has no representation in host.notifications.list@1.0",
        },
      };
    }
    const { cursor, ...rest } = request;
    return {
      ok: true,
      value: {
        ...rest,
        filter:
          request.filter === "recent" ? ("all" as const) : ("unread" as const),
        ...(cursor === undefined
          ? {}
          : { cursor: { updatedAt: cursor.updatedAt, id: cursor.id } }),
      },
    };
  },
  // `entries` is narrowed rather than passed through. A major-1 caller's rows
  // are already excluded inside SQL - the projection, not this bridge, is what
  // keeps pages, cursors, and summaries consistent - so this filter is dead
  // code in practice. It exists because the bridge must be TOTAL over its
  // declared input: if a future read path ever forgets the projection, a
  // short page beats an unrepresentable arm reaching a v1.1.7 client.
  downgradeResponse: (response) => ({
    ok: true,
    value: {
      entries: response.entries.filter(isReleasedHostNotificationEntry),
      nextCursor:
        response.nextCursor === null
          ? null
          : {
              updatedAt: response.nextCursor.updatedAt,
              id: response.nextCursor.id,
            },
    },
  }),
});

export const hostNotificationsListUpgradeV25ToV26 = defineUpgradePath<
  typeof hostNotificationsListV25,
  typeof hostNotificationsListV26
>({
  from: hostNotificationsListV25.schemaVersion,
  to: hostNotificationsListV26.schemaVersion,
  // A `@2.5` response is a valid `@2.6` response: the union only gains arms.
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const hostNotificationsListUpgradeV26ToV27 = defineUpgradePath<
  typeof hostNotificationsListV26,
  typeof hostNotificationsListV27
>({
  from: hostNotificationsListV26.schemaVersion,
  to: hostNotificationsListV27.schemaVersion,
  // A `@2.6` response is a valid `@2.7` response: the union only gains arms.
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const hostNotificationsListUpgradeV27ToV28 = defineUpgradePath<
  typeof hostNotificationsListV27,
  typeof hostNotificationsListV28
>({
  from: hostNotificationsListV27.schemaVersion,
  to: hostNotificationsListV28.schemaVersion,
  // A `@2.7` response is a valid `@2.8` response: the union only gains arms.
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const hostNotificationsListDowngradeV28ToV10 = defineDowngradePath<
  typeof hostNotificationsListV28,
  typeof hostNotificationsListV10
>({
  from: hostNotificationsListV28.schemaVersion,
  to: hostNotificationsListV10.schemaVersion,
  downgradeRequest: (request) => {
    if ("home" in request) {
      return {
        ok: false,
        error: {
          code: "DOWNGRADE_UNSUPPORTED",
          message:
            "The local durable-home projection has no representation in host.notifications.list@1.0",
        },
      };
    }
    if (request.filter === "attention") {
      return {
        ok: false,
        error: {
          code: "DOWNGRADE_UNSUPPORTED",
          message:
            "The attention projection has no representation in host.notifications.list@1.0",
        },
      };
    }
    const { cursor, ...rest } = request;
    return {
      ok: true,
      value: {
        ...rest,
        filter:
          request.filter === "recent" ? ("all" as const) : ("unread" as const),
        ...(cursor === undefined
          ? {}
          : { cursor: { updatedAt: cursor.updatedAt, id: cursor.id } }),
      },
    };
  },
  // `entries` is narrowed rather than passed through. A major-1 caller's rows
  // are already excluded inside SQL - the projection, not this bridge, is what
  // keeps pages, cursors, and summaries consistent - so this filter is dead
  // code in practice. It exists because the bridge must be TOTAL over its
  // declared input: if a future read path ever forgets the projection, a
  // short page beats an unrepresentable arm reaching a v1.1.7 client.
  downgradeResponse: (response) => ({
    ok: true,
    value: {
      entries: response.entries.filter(isReleasedHostNotificationEntry),
      nextCursor:
        response.nextCursor === null
          ? null
          : {
              updatedAt: response.nextCursor.updatedAt,
              id: response.nextCursor.id,
            },
    },
  }),
});

const watchMode = lazySchema(() =>
  z.enum(["automatic", "watch", "mentions", "mute"]),
);
const notificationWatchRequest = lazySchema(() =>
  z.strictObject({
    epicId: z.string().min(1).max(191),
    chatId: z.string().min(1).max(191).nullable(),
    mode: watchMode.optional(),
  }),
);
export type NotificationWatchRequest = z.infer<typeof notificationWatchRequest>;
export type NotificationWatchMode = z.infer<typeof watchMode>;

export const hostNotificationsWatch = defineRpcContract({
  method: "host.notifications.watch",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: notificationWatchRequest,
  responseSchema: lazySchema(() => z.strictObject({ mode: watchMode })),
});

export const hostNotificationsMarkRead = defineRpcContract({
  method: "host.notifications.markRead",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostNotificationsMarkReadRequestSchema,
  responseSchema: hostNotificationsMarkReadResponseSchema,
});

export const hostNotificationsMarkAllRead = defineRpcContract({
  method: "host.notifications.markAllRead",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostNotificationsMarkAllReadRequestSchema,
  responseSchema: hostNotificationsMarkAllReadResponseSchema,
});

export const hostNotificationsMarkAllReadV11 = defineRpcContract({
  method: "host.notifications.markAllRead",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: hostNotificationsMarkAllReadRequestSchemaV11,
  responseSchema: hostNotificationsMarkAllReadResponseSchema,
});

export const hostNotificationsMarkAllReadUpgradeV10ToV11 = defineUpgradePath<
  typeof hostNotificationsMarkAllRead,
  typeof hostNotificationsMarkAllReadV11
>({
  from: hostNotificationsMarkAllRead.schemaVersion,
  to: hostNotificationsMarkAllReadV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const hostNotificationsClearAll = defineRpcContract({
  method: "host.notifications.clearAll",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostNotificationsClearAllRequestSchema,
  responseSchema: hostNotificationsClearAllResponseSchema,
});

export const hostNotificationsClearAllV11 = defineRpcContract({
  method: "host.notifications.clearAll",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: hostNotificationsClearAllRequestSchemaV11,
  responseSchema: hostNotificationsClearAllResponseSchema,
});

export const hostNotificationsClearAllUpgradeV10ToV11 = defineUpgradePath<
  typeof hostNotificationsClearAll,
  typeof hostNotificationsClearAllV11
>({
  from: hostNotificationsClearAll.schemaVersion,
  to: hostNotificationsClearAllV11.schemaVersion,
  // An upgraded `@1.0` request carries no `home`, and must not acquire one.
  // Absence is the released meaning - "the whole origin" - and synthesizing
  // `"local"` here would silently NARROW a clear the caller asked to be
  // total, which is the one direction of this mistake that loses nothing
  // visibly and is therefore the one that would survive review.
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const hostNotificationsSubscribeV10 = defineStreamRpcContract({
  method: "host.notifications.subscribe",
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: hostNotificationsSubscribeOpenRequestSchemaV10,
  serverFrameSchema: hostNotificationsSubscribeServerFrameSchemaV10,
  clientFrameSchema: hostNotificationsSubscribeClientFrameSchema,
});

export const hostNotificationsFeedSubscribeV10 = defineStreamRpcContract({
  method: "host.notifications.feed.subscribe",
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: hostNotificationsSubscribeOpenRequestSchema,
  serverFrameSchema: hostNotificationsSubscribeServerFrameSchema,
  clientFrameSchema: hostNotificationsSubscribeClientFrameSchema,
});

/**
 * Cloud-backed feed. This is deliberately a distinct optional method rather
 * than a new major of the frozen local-feed stream: a stream has no
 * cross-major bridge, so publishing it as a v2 major would reject deployed
 * v1 clients before they could choose their compatible local projection.
 *
 * The cloud model is IMMUTABLE OCCURRENCE ENTRIES plus monotonic markers, and
 * the wire follows from that. A row's identity is its `entryId`: a reopened
 * approval is a DIFFERENT entry, never an edit of the one it replaces, so
 * there is no occurrence token to guard a mutation with and no idempotency key
 * to protect a set-once marker write. Nothing on this surface is ordered or
 * incremental either - the relay only ever sends whole snapshots, so there are
 * no `changes`/`removals` frames a client could apply out of order.
 */
export const hostNotificationsCloudFeedRowSchema = lazySchema(() =>
  z.object({
    /**
     * The occurrence's identity, minted by the producing host and never reused.
     * OPAQUE to the client: it is a key, never something to parse or order by.
     */
    entryId: z.string().min(1).max(191),
    /**
     * Which machine this happened on. DISPLAY AND NAVIGATION metadata only -
     * mutations address the entry, never the host, so a row from an offline or
     * retired host is still fully actionable in the feed.
     */
    originHostId: z.string().min(1),
    /**
     * The grouping key (the former semantic id, `approval.requested:<chatId>`),
     * demoted from identity. Two entries sharing it are two occurrences of the
     * same thing; only the newest is ever visible.
     */
    coalesceKey: z.string().min(1).max(191),
    /** The v1-shaped projection of the entry, so every existing renderer
     * formatter, lifecycle classifier and payload parser reads a cloud row and a
     * local row through one type. `id` carries the `entryId`. */
    entry: hostNotificationEntrySchema,
    /** Snapshotted by the producing host at creation. Accepted staleness: a
     * later rename does not rewrite an immutable entry. */
    presentation: z.object({
      epicTitle: z.string().nullable(),
      chatTitle: z.string().nullable(),
    }),
  }),
);
export type HostNotificationsCloudFeedRow = z.infer<
  typeof hostNotificationsCloudFeedRowSchema
>;

export const hostNotificationsCloudFeedSummarySchema = lazySchema(() =>
  z.object({
    totalCount: z.number().int().nonnegative(),
    unreadCount: z.number().int().nonnegative(),
    attentionCount: z.number().int().nonnegative(),
  }),
);
export type HostNotificationsCloudFeedSummary = z.infer<
  typeof hostNotificationsCloudFeedSummarySchema
>;

export const hostNotificationsCloudFeedSubscribeOpenRequestSchemaV10 =
  lazySchema(() => z.object({}));
export type HostNotificationsCloudFeedSubscribeOpenRequestV10 = z.infer<
  typeof hostNotificationsCloudFeedSubscribeOpenRequestSchemaV10
>;

/**
 * SNAPSHOT-ONLY. Every `snapshot` frame is the complete visible feed at one
 * `version`, so a client never reconstructs state from a sequence of deltas
 * and a dropped or duplicated frame costs nothing. A user's feed is tens of
 * rows; the bandwidth this trades away buys the absence of an entire class of
 * ordering bug.
 *
 * `version` is the cloud's per-user change sequence. The client's only use for
 * it is to name the feed it is LOOKING AT when it issues a `clearAll`.
 */
const hostNotificationsCloudFeedSnapshotSchemaV10 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    connectionState: z.literal("connected"),
    version: z.number().int().nonnegative(),
    rows: z.array(hostNotificationsCloudFeedRowSchema),
    summary: hostNotificationsCloudFeedSummarySchema,
  }),
);
const hostNotificationsCloudFeedConnectionStateSchemaV10 = lazySchema(() =>
  z.object({
    kind: z.literal("connectionState"),
    ...textFrameFields,
    connectionState: z.literal("reconnecting"),
  }),
);
const hostNotificationsCloudFeedPongSchemaV10 = lazySchema(() =>
  z.object({
    kind: z.literal("pong"),
    ...textFrameFields,
  }),
);
export const hostNotificationsCloudFeedSubscribeServerFrameSchemaV10 =
  lazySchema(() =>
    z.discriminatedUnion("kind", [
      hostNotificationsCloudFeedSnapshotSchemaV10,
      hostNotificationsCloudFeedConnectionStateSchemaV10,
      hostNotificationsCloudFeedPongSchemaV10,
    ]),
  );
export type HostNotificationsCloudFeedSubscribeServerFrameV10 = z.infer<
  typeof hostNotificationsCloudFeedSubscribeServerFrameSchemaV10
>;

export const hostNotificationsCloudFeedSubscribeClientFrameSchemaV10 =
  lazySchema(() =>
    z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("ping"), ...textFrameFields }),
    ]),
  );
export type HostNotificationsCloudFeedSubscribeClientFrameV10 = z.infer<
  typeof hostNotificationsCloudFeedSubscribeClientFrameSchemaV10
>;

export const hostNotificationsCloudFeedSubscribeV10 = defineStreamRpcContract({
  method: "host.notifications.cloudFeed.subscribe",
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: hostNotificationsCloudFeedSubscribeOpenRequestSchemaV10,
  serverFrameSchema: hostNotificationsCloudFeedSubscribeServerFrameSchemaV10,
  clientFrameSchema: hostNotificationsCloudFeedSubscribeClientFrameSchemaV10,
});

/**
 * Cloud feed `@1.1` uses the V22 entry union for `host.operation.finished`
 * and parked-browser notifications. Keep V10 frozen because an unknown
 * entry kind fails parsing of the entire snapshot.
 *
 * The V11 parser reads both V10 and V11 frames. The host filters rows with
 * `visibleHostNotificationKinds` for the negotiated version.
 */
export const hostNotificationsCloudFeedRowSchemaV11 = lazySchema(() =>
  z.object({
    ...hostNotificationsCloudFeedRowSchema.shape,
    entry: hostNotificationEntrySchemaV22,
  }),
);
export type HostNotificationsCloudFeedRowV11 = z.infer<
  typeof hostNotificationsCloudFeedRowSchemaV11
>;

const hostNotificationsCloudFeedSnapshotSchemaV11 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    connectionState: z.literal("connected"),
    version: z.number().int().nonnegative(),
    rows: z.array(hostNotificationsCloudFeedRowSchemaV11),
    summary: hostNotificationsCloudFeedSummarySchema,
  }),
);
export const hostNotificationsCloudFeedSubscribeServerFrameSchemaV11 =
  lazySchema(() =>
    z.discriminatedUnion("kind", [
      hostNotificationsCloudFeedSnapshotSchemaV11,
      z.object({
        kind: z.literal("connectionState"),
        ...textFrameFields,
        connectionState: z.literal("reconnecting"),
      }),
      z.object({
        kind: z.literal("pong"),
        ...textFrameFields,
      }),
    ]),
  );
export type HostNotificationsCloudFeedSubscribeServerFrameV11 = z.infer<
  typeof hostNotificationsCloudFeedSubscribeServerFrameSchemaV11
>;

/** Additive minor: same open request and client frames, widened entry union. */
export const hostNotificationsCloudFeedSubscribeV11 = defineStreamRpcContract({
  method: "host.notifications.cloudFeed.subscribe",
  schemaVersion: { major: 1, minor: 1 } as const,
  openRequestSchema: hostNotificationsCloudFeedSubscribeOpenRequestSchemaV10,
  serverFrameSchema: hostNotificationsCloudFeedSubscribeServerFrameSchemaV11,
  clientFrameSchema: hostNotificationsCloudFeedSubscribeClientFrameSchemaV10,
});

/**
 * `@1.2` stamps an exact cloud-home partition. The inherited `rows` and
 * `summary` fields now describe that one partition; `nextCursor: null` makes
 * the complete-snapshot cursor contract explicit. This is a new selected
 * snapshot variant; the `@1.1` frame union remains a subset of `@1.2`.
 *
 * This partition work was authored as `@1.1` on its branch and re-minted here:
 * mainline independently shipped its own `@1.1` (the widened entry union
 * above), and a released minor is frozen, so the two could not share a number.
 * The partition snapshot therefore extends the `@1.1` SNAPSHOT rather than the
 * `@1.0` one - a later minor that dropped the widened `entry` union would be a
 * server frame regressing against an earlier minor, which the registry
 * validator rejects outright.
 */
const hostNotificationsCloudFeedPartitionSnapshotSchemaV12 = lazySchema(() =>
  hostNotificationsCloudFeedSnapshotSchemaV11.extend({
    kind: z.literal("partitionSnapshot"),
    partition: hostNotificationsCloudPartitionSchema,
  }),
);
export const hostNotificationsCloudFeedSubscribeServerFrameSchemaV12 =
  lazySchema(() =>
    z.discriminatedUnion("kind", [
      hostNotificationsCloudFeedPartitionSnapshotSchemaV12,
      hostNotificationsCloudFeedSnapshotSchemaV11,
      hostNotificationsCloudFeedConnectionStateSchemaV10,
      hostNotificationsCloudFeedPongSchemaV10,
    ]),
  );
export type HostNotificationsCloudFeedSubscribeServerFrameV12 = z.infer<
  typeof hostNotificationsCloudFeedSubscribeServerFrameSchemaV12
>;

export const hostNotificationsCloudFeedSubscribeV12 = defineStreamRpcContract({
  method: "host.notifications.cloudFeed.subscribe",
  schemaVersion: { major: 1, minor: 2 } as const,
  openRequestSchema: hostNotificationsCloudFeedSubscribeOpenRequestSchemaV10,
  serverFrameSchema: hostNotificationsCloudFeedSubscribeServerFrameSchemaV12,
  clientFrameSchema: hostNotificationsCloudFeedSubscribeClientFrameSchemaV10,
});

/**
 * Cloud feed `@1.3` uses {@link hostNotificationEntrySchemaV23}. Its
 * parser accepts V13 and earlier frames. The host filters rows with
 * `visibleHostNotificationKinds` for the negotiated version.
 */
export const hostNotificationsCloudFeedRowSchemaV13 = lazySchema(() =>
  z.object({
    ...hostNotificationsCloudFeedRowSchema.shape,
    entry: hostNotificationEntrySchemaV23,
  }),
);
export type HostNotificationsCloudFeedRowV13 = z.infer<
  typeof hostNotificationsCloudFeedRowSchemaV13
>;

const hostNotificationsCloudFeedSnapshotSchemaV13 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    connectionState: z.literal("connected"),
    version: z.number().int().nonnegative(),
    rows: z.array(hostNotificationsCloudFeedRowSchemaV13),
    summary: hostNotificationsCloudFeedSummarySchema,
  }),
);
const hostNotificationsCloudFeedPartitionSnapshotSchemaV13 = lazySchema(() =>
  hostNotificationsCloudFeedSnapshotSchemaV13.extend({
    kind: z.literal("partitionSnapshot"),
    partition: hostNotificationsCloudPartitionSchema,
  }),
);
export const hostNotificationsCloudFeedSubscribeServerFrameSchemaV13 =
  lazySchema(() =>
    z.discriminatedUnion("kind", [
      hostNotificationsCloudFeedPartitionSnapshotSchemaV13,
      hostNotificationsCloudFeedSnapshotSchemaV13,
      hostNotificationsCloudFeedConnectionStateSchemaV10,
      hostNotificationsCloudFeedPongSchemaV10,
    ]),
  );
export type HostNotificationsCloudFeedSubscribeServerFrameV13 = z.infer<
  typeof hostNotificationsCloudFeedSubscribeServerFrameSchemaV13
>;

/** Additive minor: same open request and client frames, widened entry union. */
export const hostNotificationsCloudFeedSubscribeV13 = defineStreamRpcContract({
  method: "host.notifications.cloudFeed.subscribe",
  schemaVersion: { major: 1, minor: 3 } as const,
  openRequestSchema: hostNotificationsCloudFeedSubscribeOpenRequestSchemaV10,
  serverFrameSchema: hostNotificationsCloudFeedSubscribeServerFrameSchemaV13,
  clientFrameSchema: hostNotificationsCloudFeedSubscribeClientFrameSchemaV10,
});

/**
 * `@1.4` of the cloud feed row: identical envelope, entry slot widened to
 * `hostNotificationEntrySchemaV24`. Its own minor because `@1.3` is on
 * staging. A V14 frame is a strict superset of a V13 frame.
 */
export const hostNotificationsCloudFeedRowSchemaV14 = lazySchema(() =>
  z.object({
    ...hostNotificationsCloudFeedRowSchema.shape,
    entry: hostNotificationEntrySchemaV24,
  }),
);
export type HostNotificationsCloudFeedRowV14 = z.infer<
  typeof hostNotificationsCloudFeedRowSchemaV14
>;

const hostNotificationsCloudFeedSnapshotSchemaV14 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    connectionState: z.literal("connected"),
    version: z.number().int().nonnegative(),
    rows: z.array(hostNotificationsCloudFeedRowSchemaV14),
    summary: hostNotificationsCloudFeedSummarySchema,
  }),
);
const hostNotificationsCloudFeedPartitionSnapshotSchemaV14 = lazySchema(() =>
  hostNotificationsCloudFeedSnapshotSchemaV14.extend({
    kind: z.literal("partitionSnapshot"),
    partition: hostNotificationsCloudPartitionSchema,
  }),
);
export const hostNotificationsCloudFeedSubscribeServerFrameSchemaV14 =
  lazySchema(() =>
    z.discriminatedUnion("kind", [
      hostNotificationsCloudFeedPartitionSnapshotSchemaV14,
      hostNotificationsCloudFeedSnapshotSchemaV14,
      hostNotificationsCloudFeedConnectionStateSchemaV10,
      hostNotificationsCloudFeedPongSchemaV10,
    ]),
  );
export type HostNotificationsCloudFeedSubscribeServerFrameV14 = z.infer<
  typeof hostNotificationsCloudFeedSubscribeServerFrameSchemaV14
>;

/** Additive minor: same open request and client frames, widened entry union. */
export const hostNotificationsCloudFeedSubscribeV14 = defineStreamRpcContract({
  method: "host.notifications.cloudFeed.subscribe",
  schemaVersion: { major: 1, minor: 4 } as const,
  openRequestSchema: hostNotificationsCloudFeedSubscribeOpenRequestSchemaV10,
  serverFrameSchema: hostNotificationsCloudFeedSubscribeServerFrameSchemaV14,
  clientFrameSchema: hostNotificationsCloudFeedSubscribeClientFrameSchemaV10,
});

/**
 * `@1.5` of the cloud feed row: identical envelope, entry slot widened to
 * `hostNotificationEntrySchemaV25` (`sandbox.notice`). Its own minor because
 * `@1.4` is on staging. A V15 frame is a strict superset of a V14 frame.
 */
export const hostNotificationsCloudFeedRowSchemaV15 = lazySchema(() =>
  z.object({
    ...hostNotificationsCloudFeedRowSchema.shape,
    entry: hostNotificationEntrySchemaV25,
  }),
);
export type HostNotificationsCloudFeedRowV15 = z.infer<
  typeof hostNotificationsCloudFeedRowSchemaV15
>;

const hostNotificationsCloudFeedSnapshotSchemaV15 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    connectionState: z.literal("connected"),
    version: z.number().int().nonnegative(),
    rows: z.array(hostNotificationsCloudFeedRowSchemaV15),
    summary: hostNotificationsCloudFeedSummarySchema,
  }),
);
const hostNotificationsCloudFeedPartitionSnapshotSchemaV15 = lazySchema(() =>
  hostNotificationsCloudFeedSnapshotSchemaV15.extend({
    kind: z.literal("partitionSnapshot"),
    partition: hostNotificationsCloudPartitionSchema,
  }),
);
export const hostNotificationsCloudFeedSubscribeServerFrameSchemaV15 =
  lazySchema(() =>
    z.discriminatedUnion("kind", [
      hostNotificationsCloudFeedPartitionSnapshotSchemaV15,
      hostNotificationsCloudFeedSnapshotSchemaV15,
      hostNotificationsCloudFeedConnectionStateSchemaV10,
      hostNotificationsCloudFeedPongSchemaV10,
    ]),
  );
export type HostNotificationsCloudFeedSubscribeServerFrameV15 = z.infer<
  typeof hostNotificationsCloudFeedSubscribeServerFrameSchemaV15
>;

/** Additive minor: same open request and client frames, widened entry union. */
export const hostNotificationsCloudFeedSubscribeV15 = defineStreamRpcContract({
  method: "host.notifications.cloudFeed.subscribe",
  schemaVersion: { major: 1, minor: 5 } as const,
  openRequestSchema: hostNotificationsCloudFeedSubscribeOpenRequestSchemaV10,
  serverFrameSchema: hostNotificationsCloudFeedSubscribeServerFrameSchemaV15,
  clientFrameSchema: hostNotificationsCloudFeedSubscribeClientFrameSchemaV10,
});

export const hostNotificationsCloudFeedRowSchemaV16 = lazySchema(() =>
  z.object({
    ...hostNotificationsCloudFeedRowSchema.shape,
    entry: hostNotificationCloudEntrySchemaV26,
  }),
);
export type HostNotificationsCloudFeedRowV16 = z.infer<
  typeof hostNotificationsCloudFeedRowSchemaV16
>;

const hostNotificationsCloudFeedSnapshotSchemaV16 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    connectionState: z.literal("connected"),
    version: z.number().int().nonnegative(),
    rows: z.array(hostNotificationsCloudFeedRowSchemaV16),
    summary: hostNotificationsCloudFeedSummarySchema,
  }),
);
const hostNotificationsCloudFeedPartitionSnapshotSchemaV16 = lazySchema(() =>
  hostNotificationsCloudFeedSnapshotSchemaV16.extend({
    kind: z.literal("partitionSnapshot"),
    partition: hostNotificationsCloudPartitionSchema,
  }),
);
export const hostNotificationsCloudFeedSubscribeServerFrameSchemaV16 =
  lazySchema(() =>
    z.discriminatedUnion("kind", [
      hostNotificationsCloudFeedPartitionSnapshotSchemaV16,
      hostNotificationsCloudFeedSnapshotSchemaV16,
      hostNotificationsCloudFeedConnectionStateSchemaV10,
      hostNotificationsCloudFeedPongSchemaV10,
    ]),
  );
export type HostNotificationsCloudFeedSubscribeServerFrameV16 = z.infer<
  typeof hostNotificationsCloudFeedSubscribeServerFrameSchemaV16
>;

/** Additive minor: same open request and client frames, widened entry union. */
export const hostNotificationsCloudFeedSubscribeV16 = defineStreamRpcContract({
  method: "host.notifications.cloudFeed.subscribe",
  schemaVersion: { major: 1, minor: 6 } as const,
  openRequestSchema: hostNotificationsCloudFeedSubscribeOpenRequestSchemaV10,
  serverFrameSchema: hostNotificationsCloudFeedSubscribeServerFrameSchemaV16,
  clientFrameSchema: hostNotificationsCloudFeedSubscribeClientFrameSchemaV10,
});

export const hostNotificationsCloudFeedRowSchemaV17 = lazySchema(() =>
  z.object({
    ...hostNotificationsCloudFeedRowSchema.shape,
    entry: hostNotificationCloudEntrySchemaV27,
  }),
);
export type HostNotificationsCloudFeedRowV17 = z.infer<
  typeof hostNotificationsCloudFeedRowSchemaV17
>;

const hostNotificationsCloudFeedSnapshotSchemaV17 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    connectionState: z.literal("connected"),
    version: z.number().int().nonnegative(),
    rows: z.array(hostNotificationsCloudFeedRowSchemaV17),
    summary: hostNotificationsCloudFeedSummarySchema,
  }),
);
const hostNotificationsCloudFeedPartitionSnapshotSchemaV17 = lazySchema(() =>
  hostNotificationsCloudFeedSnapshotSchemaV17.extend({
    kind: z.literal("partitionSnapshot"),
    partition: hostNotificationsCloudPartitionSchema,
  }),
);
export const hostNotificationsCloudFeedSubscribeServerFrameSchemaV17 =
  lazySchema(() =>
    z.discriminatedUnion("kind", [
      hostNotificationsCloudFeedPartitionSnapshotSchemaV17,
      hostNotificationsCloudFeedSnapshotSchemaV17,
      hostNotificationsCloudFeedConnectionStateSchemaV10,
      hostNotificationsCloudFeedPongSchemaV10,
    ]),
  );
export type HostNotificationsCloudFeedSubscribeServerFrameV17 = z.infer<
  typeof hostNotificationsCloudFeedSubscribeServerFrameSchemaV17
>;

/** Additive minor: same open request and client frames, widened entry union. */
export const hostNotificationsCloudFeedSubscribeV17 = defineStreamRpcContract({
  method: "host.notifications.cloudFeed.subscribe",
  schemaVersion: { major: 1, minor: 7 } as const,
  openRequestSchema: hostNotificationsCloudFeedSubscribeOpenRequestSchemaV10,
  serverFrameSchema: hostNotificationsCloudFeedSubscribeServerFrameSchemaV17,
  clientFrameSchema: hostNotificationsCloudFeedSubscribeClientFrameSchemaV10,
});

export const hostNotificationsCloudFeedRowSchemaV18 = lazySchema(() =>
  z.object({
    ...hostNotificationsCloudFeedRowSchema.shape,
    entry: hostNotificationCloudEntrySchemaV28,
  }),
);
export type HostNotificationsCloudFeedRowV18 = z.infer<
  typeof hostNotificationsCloudFeedRowSchemaV18
>;

const hostNotificationsCloudFeedSnapshotSchemaV18 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    connectionState: z.literal("connected"),
    version: z.number().int().nonnegative(),
    rows: z.array(hostNotificationsCloudFeedRowSchemaV18),
    summary: hostNotificationsCloudFeedSummarySchema,
  }),
);
const hostNotificationsCloudFeedPartitionSnapshotSchemaV18 = lazySchema(() =>
  hostNotificationsCloudFeedSnapshotSchemaV18.extend({
    kind: z.literal("partitionSnapshot"),
    partition: hostNotificationsCloudPartitionSchema,
  }),
);
export const hostNotificationsCloudFeedSubscribeServerFrameSchemaV18 =
  lazySchema(() =>
    z.discriminatedUnion("kind", [
      hostNotificationsCloudFeedPartitionSnapshotSchemaV18,
      hostNotificationsCloudFeedSnapshotSchemaV18,
      hostNotificationsCloudFeedConnectionStateSchemaV10,
      hostNotificationsCloudFeedPongSchemaV10,
    ]),
  );
export type HostNotificationsCloudFeedSubscribeServerFrameV18 = z.infer<
  typeof hostNotificationsCloudFeedSubscribeServerFrameSchemaV18
>;

/** Additive minor: same open request and client frames, widened entry union. */
export const hostNotificationsCloudFeedSubscribeV18 = defineStreamRpcContract({
  method: "host.notifications.cloudFeed.subscribe",
  schemaVersion: { major: 1, minor: 8 } as const,
  openRequestSchema: hostNotificationsCloudFeedSubscribeOpenRequestSchemaV10,
  serverFrameSchema: hostNotificationsCloudFeedSubscribeServerFrameSchemaV18,
  clientFrameSchema: hostNotificationsCloudFeedSubscribeClientFrameSchemaV10,
});

export const hostNotificationsCloudFeedRowSchemaV19 = lazySchema(() =>
  z.object({
    ...hostNotificationsCloudFeedRowSchema.shape,
    entry: hostNotificationCloudEntrySchemaV29,
  }),
);
export type HostNotificationsCloudFeedRowV19 = z.infer<
  typeof hostNotificationsCloudFeedRowSchemaV19
>;

const hostNotificationsCloudFeedSnapshotSchemaV19 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    connectionState: z.literal("connected"),
    version: z.number().int().nonnegative(),
    rows: z.array(hostNotificationsCloudFeedRowSchemaV19),
    summary: hostNotificationsCloudFeedSummarySchema,
  }),
);
const hostNotificationsCloudFeedPartitionSnapshotSchemaV19 = lazySchema(() =>
  hostNotificationsCloudFeedSnapshotSchemaV19.extend({
    kind: z.literal("partitionSnapshot"),
    partition: hostNotificationsCloudPartitionSchema,
  }),
);
export const hostNotificationsCloudFeedSubscribeServerFrameSchemaV19 =
  lazySchema(() =>
    z.discriminatedUnion("kind", [
      hostNotificationsCloudFeedPartitionSnapshotSchemaV19,
      hostNotificationsCloudFeedSnapshotSchemaV19,
      hostNotificationsCloudFeedConnectionStateSchemaV10,
      hostNotificationsCloudFeedPongSchemaV10,
    ]),
  );
export type HostNotificationsCloudFeedSubscribeServerFrameV19 = z.infer<
  typeof hostNotificationsCloudFeedSubscribeServerFrameSchemaV19
>;

/** Additive minor: same open request and client frames, widened entry union. */
export const hostNotificationsCloudFeedSubscribeV19 = defineStreamRpcContract({
  method: "host.notifications.cloudFeed.subscribe",
  schemaVersion: { major: 1, minor: 9 } as const,
  openRequestSchema: hostNotificationsCloudFeedSubscribeOpenRequestSchemaV10,
  serverFrameSchema: hostNotificationsCloudFeedSubscribeServerFrameSchemaV19,
  clientFrameSchema: hostNotificationsCloudFeedSubscribeClientFrameSchemaV10,
});

export const hostNotificationsCloudFeedRowSchemaV110 = lazySchema(() =>
  z.object({
    ...hostNotificationsCloudFeedRowSchema.shape,
    entry: hostNotificationCloudEntrySchemaV210,
  }),
);
export type HostNotificationsCloudFeedRowV110 = z.infer<
  typeof hostNotificationsCloudFeedRowSchemaV110
>;

const hostNotificationsCloudFeedSnapshotSchemaV110 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    connectionState: z.literal("connected"),
    version: z.number().int().nonnegative(),
    rows: z.array(hostNotificationsCloudFeedRowSchemaV110),
    summary: hostNotificationsCloudFeedSummarySchema,
  }),
);
const hostNotificationsCloudFeedPartitionSnapshotSchemaV110 = lazySchema(() =>
  hostNotificationsCloudFeedSnapshotSchemaV110.extend({
    kind: z.literal("partitionSnapshot"),
    partition: hostNotificationsCloudPartitionSchema,
  }),
);
export const hostNotificationsCloudFeedSubscribeServerFrameSchemaV110 =
  lazySchema(() =>
    z.discriminatedUnion("kind", [
      hostNotificationsCloudFeedPartitionSnapshotSchemaV110,
      hostNotificationsCloudFeedSnapshotSchemaV110,
      hostNotificationsCloudFeedConnectionStateSchemaV10,
      hostNotificationsCloudFeedPongSchemaV10,
    ]),
  );
export type HostNotificationsCloudFeedSubscribeServerFrameV110 = z.infer<
  typeof hostNotificationsCloudFeedSubscribeServerFrameSchemaV110
>;

/** Additive minor: `@1.9`'s open request and client frames; the entry union
 * widens by `request.opened`. */
export const hostNotificationsCloudFeedSubscribeV110 = defineStreamRpcContract({
  method: "host.notifications.cloudFeed.subscribe",
  schemaVersion: { major: 1, minor: 10 } as const,
  openRequestSchema: hostNotificationsCloudFeedSubscribeOpenRequestSchemaV10,
  serverFrameSchema: hostNotificationsCloudFeedSubscribeServerFrameSchemaV110,
  clientFrameSchema: hostNotificationsCloudFeedSubscribeClientFrameSchemaV10,
});

export const hostNotificationsCloudFeedRowSchemaV111 = lazySchema(() =>
  z.object({
    ...hostNotificationsCloudFeedRowSchema.shape,
    entry: hostNotificationCloudEntrySchemaV211,
  }),
);
export type HostNotificationsCloudFeedRowV111 = z.infer<
  typeof hostNotificationsCloudFeedRowSchemaV111
>;

const hostNotificationsCloudFeedSnapshotSchemaV111 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    connectionState: z.literal("connected"),
    version: z.number().int().nonnegative(),
    rows: z.array(hostNotificationsCloudFeedRowSchemaV111),
    summary: hostNotificationsCloudFeedSummarySchema,
  }),
);
const hostNotificationsCloudFeedPartitionSnapshotSchemaV111 = lazySchema(() =>
  hostNotificationsCloudFeedSnapshotSchemaV111.extend({
    kind: z.literal("partitionSnapshot"),
    partition: hostNotificationsCloudPartitionSchema,
  }),
);
export const hostNotificationsCloudFeedSubscribeServerFrameSchemaV111 =
  lazySchema(() =>
    z.discriminatedUnion("kind", [
      hostNotificationsCloudFeedPartitionSnapshotSchemaV111,
      hostNotificationsCloudFeedSnapshotSchemaV111,
      hostNotificationsCloudFeedConnectionStateSchemaV10,
      hostNotificationsCloudFeedPongSchemaV10,
    ]),
  );
export type HostNotificationsCloudFeedSubscribeServerFrameV111 = z.infer<
  typeof hostNotificationsCloudFeedSubscribeServerFrameSchemaV111
>;

/** Additive minor: `@1.10`'s open request and client frames; the entry union
 * widens by `a2a.review.decided`. */
export const hostNotificationsCloudFeedSubscribeV111 = defineStreamRpcContract({
  method: "host.notifications.cloudFeed.subscribe",
  schemaVersion: { major: 1, minor: 11 } as const,
  openRequestSchema: hostNotificationsCloudFeedSubscribeOpenRequestSchemaV10,
  serverFrameSchema: hostNotificationsCloudFeedSubscribeServerFrameSchemaV111,
  clientFrameSchema: hostNotificationsCloudFeedSubscribeClientFrameSchemaV10,
});

export const hostNotificationsCloudFeedRowSchemaV112 = lazySchema(() =>
  z.object({
    ...hostNotificationsCloudFeedRowSchema.shape,
    entry: hostNotificationCloudEntrySchemaV212,
  }),
);
export type HostNotificationsCloudFeedRowV112 = z.infer<
  typeof hostNotificationsCloudFeedRowSchemaV112
>;

const hostNotificationsCloudFeedSnapshotSchemaV112 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    connectionState: z.literal("connected"),
    version: z.number().int().nonnegative(),
    rows: z.array(hostNotificationsCloudFeedRowSchemaV112),
    summary: hostNotificationsCloudFeedSummarySchema,
  }),
);
const hostNotificationsCloudFeedPartitionSnapshotSchemaV112 = lazySchema(() =>
  hostNotificationsCloudFeedSnapshotSchemaV112.extend({
    kind: z.literal("partitionSnapshot"),
    partition: hostNotificationsCloudPartitionSchema,
  }),
);
export const hostNotificationsCloudFeedSubscribeServerFrameSchemaV112 =
  lazySchema(() =>
    z.discriminatedUnion("kind", [
      hostNotificationsCloudFeedPartitionSnapshotSchemaV112,
      hostNotificationsCloudFeedSnapshotSchemaV112,
      hostNotificationsCloudFeedConnectionStateSchemaV10,
      hostNotificationsCloudFeedPongSchemaV10,
    ]),
  );
export type HostNotificationsCloudFeedSubscribeServerFrameV112 = z.infer<
  typeof hostNotificationsCloudFeedSubscribeServerFrameSchemaV112
>;

/** Additive minor: `@1.11`'s open request and client frames; the entry union
 * widens by `a2a.review.pending`. */
export const hostNotificationsCloudFeedSubscribeV112 = defineStreamRpcContract({
  method: "host.notifications.cloudFeed.subscribe",
  schemaVersion: { major: 1, minor: 12 } as const,
  openRequestSchema: hostNotificationsCloudFeedSubscribeOpenRequestSchemaV10,
  serverFrameSchema: hostNotificationsCloudFeedSubscribeServerFrameSchemaV112,
  clientFrameSchema: hostNotificationsCloudFeedSubscribeClientFrameSchemaV10,
});

export const hostNotificationsCloudFeedRowSchemaV113 = lazySchema(() =>
  z.object({
    ...hostNotificationsCloudFeedRowSchema.shape,
    entry: hostNotificationCloudEntrySchemaV213,
  }),
);
export type HostNotificationsCloudFeedRowV113 = z.infer<
  typeof hostNotificationsCloudFeedRowSchemaV113
>;

const hostNotificationsCloudFeedSnapshotSchemaV113 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    connectionState: z.literal("connected"),
    version: z.number().int().nonnegative(),
    rows: z.array(hostNotificationsCloudFeedRowSchemaV113),
    summary: hostNotificationsCloudFeedSummarySchema,
  }),
);
const hostNotificationsCloudFeedPartitionSnapshotSchemaV113 = lazySchema(() =>
  hostNotificationsCloudFeedSnapshotSchemaV113.extend({
    kind: z.literal("partitionSnapshot"),
    partition: hostNotificationsCloudPartitionSchema,
  }),
);
export const hostNotificationsCloudFeedSubscribeServerFrameSchemaV113 =
  lazySchema(() =>
    z.discriminatedUnion("kind", [
      hostNotificationsCloudFeedPartitionSnapshotSchemaV113,
      hostNotificationsCloudFeedSnapshotSchemaV113,
      hostNotificationsCloudFeedConnectionStateSchemaV10,
      hostNotificationsCloudFeedPongSchemaV10,
    ]),
  );
export type HostNotificationsCloudFeedSubscribeServerFrameV113 = z.infer<
  typeof hostNotificationsCloudFeedSubscribeServerFrameSchemaV113
>;

/** Additive minor: `@1.12`'s open request and client frames; the entry union
 * widens by `task.move.requested` and `task.move.ended`. */
export const hostNotificationsCloudFeedSubscribeV113 = defineStreamRpcContract({
  method: "host.notifications.cloudFeed.subscribe",
  schemaVersion: { major: 1, minor: 13 } as const,
  openRequestSchema: hostNotificationsCloudFeedSubscribeOpenRequestSchemaV10,
  serverFrameSchema: hostNotificationsCloudFeedSubscribeServerFrameSchemaV113,
  clientFrameSchema: hostNotificationsCloudFeedSubscribeClientFrameSchemaV10,
});

export const hostNotificationsCloudFeedRowSchemaV114 = lazySchema(() =>
  z.object({
    ...hostNotificationsCloudFeedRowSchema.shape,
    entry: hostNotificationCloudEntrySchemaV214,
  }),
);
export type HostNotificationsCloudFeedRowV114 = z.infer<
  typeof hostNotificationsCloudFeedRowSchemaV114
>;

const hostNotificationsCloudFeedSnapshotSchemaV114 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    connectionState: z.literal("connected"),
    version: z.number().int().nonnegative(),
    rows: z.array(hostNotificationsCloudFeedRowSchemaV114),
    summary: hostNotificationsCloudFeedSummarySchema,
  }),
);
const hostNotificationsCloudFeedPartitionSnapshotSchemaV114 = lazySchema(() =>
  hostNotificationsCloudFeedSnapshotSchemaV114.extend({
    kind: z.literal("partitionSnapshot"),
    partition: hostNotificationsCloudPartitionSchema,
  }),
);
export const hostNotificationsCloudFeedSubscribeServerFrameSchemaV114 =
  lazySchema(() =>
    z.discriminatedUnion("kind", [
      hostNotificationsCloudFeedPartitionSnapshotSchemaV114,
      hostNotificationsCloudFeedSnapshotSchemaV114,
      hostNotificationsCloudFeedConnectionStateSchemaV10,
      hostNotificationsCloudFeedPongSchemaV10,
    ]),
  );
export type HostNotificationsCloudFeedSubscribeServerFrameV114 = z.infer<
  typeof hostNotificationsCloudFeedSubscribeServerFrameSchemaV114
>;

/** Additive minor: `@1.13`'s open request and client frames; the entry union
 * widens by `setup.image.failed` and `setup.proposal.sent`. */
export const hostNotificationsCloudFeedSubscribeV114 = defineStreamRpcContract({
  method: "host.notifications.cloudFeed.subscribe",
  schemaVersion: { major: 1, minor: 14 } as const,
  openRequestSchema: hostNotificationsCloudFeedSubscribeOpenRequestSchemaV10,
  serverFrameSchema: hostNotificationsCloudFeedSubscribeServerFrameSchemaV114,
  clientFrameSchema: hostNotificationsCloudFeedSubscribeClientFrameSchemaV10,
});

export const hostNotificationsCloudFeedRowSchemaV115 = lazySchema(() =>
  z.object({
    ...hostNotificationsCloudFeedRowSchema.shape,
    entry: hostNotificationCloudEntrySchemaV215,
  }),
);
export type HostNotificationsCloudFeedRowV115 = z.infer<
  typeof hostNotificationsCloudFeedRowSchemaV115
>;

const hostNotificationsCloudFeedSnapshotSchemaV115 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    connectionState: z.literal("connected"),
    version: z.number().int().nonnegative(),
    rows: z.array(hostNotificationsCloudFeedRowSchemaV115),
    summary: hostNotificationsCloudFeedSummarySchema,
  }),
);
const hostNotificationsCloudFeedPartitionSnapshotSchemaV115 = lazySchema(() =>
  hostNotificationsCloudFeedSnapshotSchemaV115.extend({
    kind: z.literal("partitionSnapshot"),
    partition: hostNotificationsCloudPartitionSchema,
  }),
);
export const hostNotificationsCloudFeedSubscribeServerFrameSchemaV115 =
  lazySchema(() =>
    z.discriminatedUnion("kind", [
      hostNotificationsCloudFeedPartitionSnapshotSchemaV115,
      hostNotificationsCloudFeedSnapshotSchemaV115,
      hostNotificationsCloudFeedConnectionStateSchemaV10,
      hostNotificationsCloudFeedPongSchemaV10,
    ]),
  );
export type HostNotificationsCloudFeedSubscribeServerFrameV115 = z.infer<
  typeof hostNotificationsCloudFeedSubscribeServerFrameSchemaV115
>;

/** Additive minor: `@1.14`'s open request and client frames; the entry union
 * widens by `bot.service`, `bot.told` and `connector.approved`. */
export const hostNotificationsCloudFeedSubscribeV115 = defineStreamRpcContract({
  method: "host.notifications.cloudFeed.subscribe",
  schemaVersion: { major: 1, minor: 15 } as const,
  openRequestSchema: hostNotificationsCloudFeedSubscribeOpenRequestSchemaV10,
  serverFrameSchema: hostNotificationsCloudFeedSubscribeServerFrameSchemaV115,
  clientFrameSchema: hostNotificationsCloudFeedSubscribeClientFrameSchemaV10,
});

export const hostNotificationsCloudFeedRowSchemaV116 = lazySchema(() =>
  z.object({
    ...hostNotificationsCloudFeedRowSchema.shape,
    entry: hostNotificationCloudEntrySchemaV216,
  }),
);
export type HostNotificationsCloudFeedRowV116 = z.infer<
  typeof hostNotificationsCloudFeedRowSchemaV116
>;

const hostNotificationsCloudFeedSnapshotSchemaV116 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    connectionState: z.literal("connected"),
    version: z.number().int().nonnegative(),
    rows: z.array(hostNotificationsCloudFeedRowSchemaV116),
    summary: hostNotificationsCloudFeedSummarySchema,
  }),
);
const hostNotificationsCloudFeedPartitionSnapshotSchemaV116 = lazySchema(() =>
  hostNotificationsCloudFeedSnapshotSchemaV116.extend({
    kind: z.literal("partitionSnapshot"),
    partition: hostNotificationsCloudPartitionSchema,
  }),
);
export const hostNotificationsCloudFeedSubscribeServerFrameSchemaV116 =
  lazySchema(() =>
    z.discriminatedUnion("kind", [
      hostNotificationsCloudFeedPartitionSnapshotSchemaV116,
      hostNotificationsCloudFeedSnapshotSchemaV116,
      hostNotificationsCloudFeedConnectionStateSchemaV10,
      hostNotificationsCloudFeedPongSchemaV10,
    ]),
  );
export type HostNotificationsCloudFeedSubscribeServerFrameV116 = z.infer<
  typeof hostNotificationsCloudFeedSubscribeServerFrameSchemaV116
>;

/** Additive minor: `@1.15`'s open request and client frames; the entry union
 * widens by `connector.request.ended`. */
export const hostNotificationsCloudFeedSubscribeV116 = defineStreamRpcContract({
  method: "host.notifications.cloudFeed.subscribe",
  schemaVersion: { major: 1, minor: 16 } as const,
  openRequestSchema: hostNotificationsCloudFeedSubscribeOpenRequestSchemaV10,
  serverFrameSchema: hostNotificationsCloudFeedSubscribeServerFrameSchemaV116,
  clientFrameSchema: hostNotificationsCloudFeedSubscribeClientFrameSchemaV10,
});

export const hostNotificationsCloudFeedRowSchemaV117 = lazySchema(() =>
  z.object({
    ...hostNotificationsCloudFeedRowSchema.shape,
    entry: hostNotificationCloudEntrySchemaV217,
  }),
);
export type HostNotificationsCloudFeedRowV117 = z.infer<
  typeof hostNotificationsCloudFeedRowSchemaV117
>;

const hostNotificationsCloudFeedSnapshotSchemaV117 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    connectionState: z.literal("connected"),
    version: z.number().int().nonnegative(),
    rows: z.array(hostNotificationsCloudFeedRowSchemaV117),
    summary: hostNotificationsCloudFeedSummarySchema,
  }),
);
const hostNotificationsCloudFeedPartitionSnapshotSchemaV117 = lazySchema(() =>
  hostNotificationsCloudFeedSnapshotSchemaV117.extend({
    kind: z.literal("partitionSnapshot"),
    partition: hostNotificationsCloudPartitionSchema,
  }),
);
export const hostNotificationsCloudFeedSubscribeServerFrameSchemaV117 =
  lazySchema(() =>
    z.discriminatedUnion("kind", [
      hostNotificationsCloudFeedPartitionSnapshotSchemaV117,
      hostNotificationsCloudFeedSnapshotSchemaV117,
      hostNotificationsCloudFeedConnectionStateSchemaV10,
      hostNotificationsCloudFeedPongSchemaV10,
    ]),
  );
export type HostNotificationsCloudFeedSubscribeServerFrameV117 = z.infer<
  typeof hostNotificationsCloudFeedSubscribeServerFrameSchemaV117
>;

/** Additive minor: `@1.16`'s open request and client frames; the entry union
 * widens by `team.computer.claimed`. */
export const hostNotificationsCloudFeedSubscribeV117 = defineStreamRpcContract({
  method: "host.notifications.cloudFeed.subscribe",
  schemaVersion: { major: 1, minor: 17 } as const,
  openRequestSchema: hostNotificationsCloudFeedSubscribeOpenRequestSchemaV10,
  serverFrameSchema: hostNotificationsCloudFeedSubscribeServerFrameSchemaV117,
  clientFrameSchema: hostNotificationsCloudFeedSubscribeClientFrameSchemaV10,
});

export const hostNotificationsCloudFeedRowSchemaV118 = lazySchema(() =>
  hostNotificationsCloudFeedRowSchemaV117.extend({
    entry: hostNotificationCloudEntrySchemaV218,
  }),
);
export type HostNotificationsCloudFeedRowV118 = z.infer<
  typeof hostNotificationsCloudFeedRowSchemaV118
>;

const hostNotificationsCloudFeedSnapshotSchemaV118 = lazySchema(() =>
  hostNotificationsCloudFeedSnapshotSchemaV117.extend({
    rows: z.array(hostNotificationsCloudFeedRowSchemaV118),
  }),
);
export const hostNotificationsCloudFeedSubscribeServerFrameSchemaV118 =
  lazySchema(() =>
    z.discriminatedUnion("kind", [
      hostNotificationsCloudFeedSnapshotSchemaV118.extend({
        kind: z.literal("partitionSnapshot"),
        partition: hostNotificationsCloudPartitionSchema,
      }),
      hostNotificationsCloudFeedSnapshotSchemaV118,
      hostNotificationsCloudFeedConnectionStateSchemaV10,
      hostNotificationsCloudFeedPongSchemaV10,
    ]),
  );
export type HostNotificationsCloudFeedSubscribeServerFrameV118 = z.infer<
  typeof hostNotificationsCloudFeedSubscribeServerFrameSchemaV118
>;

export const hostNotificationsCloudFeedSubscribeV118 = defineStreamRpcContract({
  method: "host.notifications.cloudFeed.subscribe",
  schemaVersion: { major: 1, minor: 18 } as const,
  openRequestSchema: hostNotificationsCloudFeedSubscribeOpenRequestSchemaV10,
  serverFrameSchema: hostNotificationsCloudFeedSubscribeServerFrameSchemaV118,
  clientFrameSchema: hostNotificationsCloudFeedSubscribeClientFrameSchemaV10,
});

/**
 * The whole of a per-entry mutation: WHICH entry.
 *
 * A marker is set once and merged by "first time it happened", so the write is
 * idempotent by construction - retry it, duplicate it, race it, and the result
 * is the same. And because a reopen mints a NEW `entryId`, a stale command can
 * only ever name an occurrence that has already been superseded, where a no-op
 * is exactly the right outcome. That is what retires both the occurrence token
 * (which existed to stop a stale command hitting a reopened row) and the
 * idempotency key (which existed to stop a retry double-applying).
 */
export const hostNotificationsCloudFeedEntryRequestSchema = lazySchema(() =>
  z.object({
    entryId: z.string().min(1).max(191),
  }),
);
export type HostNotificationsCloudFeedEntryRequest = z.infer<
  typeof hostNotificationsCloudFeedEntryRequestSchema
>;

/**
 * Clear everything the user was LOOKING AT.
 *
 * `observedVersion` names the snapshot the click was made against, and the
 * cloud fans the clear out over exactly the entries visible at that version.
 * Membership, not a timestamp threshold: an entry that arrives afterwards - or
 * arrives late from a lagging host with an older clock - is simply not in the
 * set, so it survives no matter how many times a lost-response retry replays
 * this request. `null` means "whatever is visible now", the only honest
 * reading of a clear-all issued without a snapshot to point at.
 */
export const hostNotificationsCloudFeedClearAllRequestSchema = lazySchema(() =>
  z.object({
    observedVersion: z.number().int().nonnegative().nullable(),
  }),
);
export type HostNotificationsCloudFeedClearAllRequest = z.infer<
  typeof hostNotificationsCloudFeedClearAllRequestSchema
>;

/**
 * Mark every notification read in the cloud snapshot the user was looking at.
 * The shape matches clear-all because both operations are bounded by observed
 * feed membership rather than a host timestamp.
 */
export const hostNotificationsCloudFeedMarkAllReadRequestSchema =
  hostNotificationsCloudFeedClearAllRequestSchema;
export type HostNotificationsCloudFeedMarkAllReadRequest = z.infer<
  typeof hostNotificationsCloudFeedMarkAllReadRequestSchema
>;

/**
 * `unavailable` means the relay could not reach the cloud, and NOTHING was
 * changed anywhere - the host deliberately keeps no local shadow of the cloud
 * feed to mutate optimistically. Neither is an applied mutation.
 */
export const hostNotificationsCloudFeedMutationResponseSchema = lazySchema(() =>
  z
    .object({
      status: z.enum(["applied", "unavailable"]),
      /** The feed version after the mutation; `null` when unavailable. */
      version: z.number().int().nonnegative().nullable(),
    })
    .superRefine((value, context) => {
      if ((value.status === "applied") === (value.version !== null)) return;
      context.addIssue({
        code: "custom",
        path: ["version"],
        message: "version must be non-null exactly when status is applied",
      });
    }),
);
export type HostNotificationsCloudFeedMutationResponse = z.infer<
  typeof hostNotificationsCloudFeedMutationResponseSchema
>;

/**
 * The atomic bulk operation is additive. `unsupported` means an older cloud
 * server accepted its envelope but could not acknowledge this new operation;
 * the client may then use the released per-entry compatibility path.
 */
export const hostNotificationsCloudFeedMarkAllReadResponseSchema = lazySchema(
  () =>
    z
      .object({
        status: z.enum(["applied", "unavailable", "unsupported"]),
        /** The feed version after the mutation; `null` when it was not applied. */
        version: z.number().int().nonnegative().nullable(),
      })
      .superRefine((value, context) => {
        if ((value.status === "applied") === (value.version !== null)) return;
        context.addIssue({
          code: "custom",
          path: ["version"],
          message: "version must be non-null exactly when status is applied",
        });
      }),
);
export type HostNotificationsCloudFeedMarkAllReadResponse = z.infer<
  typeof hostNotificationsCloudFeedMarkAllReadResponseSchema
>;

export const hostNotificationsCloudFeedMarkRead = defineRpcContract({
  method: "host.notifications.cloudFeed.markRead",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostNotificationsCloudFeedEntryRequestSchema,
  responseSchema: hostNotificationsCloudFeedMutationResponseSchema,
});

export const hostNotificationsCloudFeedResolve = defineRpcContract({
  method: "host.notifications.cloudFeed.resolve",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostNotificationsCloudFeedEntryRequestSchema,
  responseSchema: hostNotificationsCloudFeedMutationResponseSchema,
});

export const hostNotificationsCloudFeedClear = defineRpcContract({
  method: "host.notifications.cloudFeed.clear",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostNotificationsCloudFeedEntryRequestSchema,
  responseSchema: hostNotificationsCloudFeedMutationResponseSchema,
});

export const hostNotificationsCloudFeedMarkAllRead = defineRpcContract({
  method: "host.notifications.cloudFeed.markAllRead",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostNotificationsCloudFeedMarkAllReadRequestSchema,
  responseSchema: hostNotificationsCloudFeedMarkAllReadResponseSchema,
});

export const hostNotificationsCloudFeedClearAll = defineRpcContract({
  method: "host.notifications.cloudFeed.clearAll",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostNotificationsCloudFeedClearAllRequestSchema,
  responseSchema: hostNotificationsCloudFeedMutationResponseSchema,
});

/** Additive minor: same open request and client frames, widened entry union. */
export const hostNotificationsFeedSubscribeV11 = defineStreamRpcContract({
  method: "host.notifications.feed.subscribe",
  schemaVersion: { major: 1, minor: 1 } as const,
  openRequestSchema: hostNotificationsSubscribeOpenRequestSchema,
  serverFrameSchema: hostNotificationsSubscribeServerFrameSchemaV11,
  clientFrameSchema: hostNotificationsSubscribeClientFrameSchema,
});

/** Additive minor: same open request and client frames, widened entry union.
 * Shipped in cli-v1.3.0 and frozen there. */
export const hostNotificationsFeedSubscribeV12 = defineStreamRpcContract({
  method: "host.notifications.feed.subscribe",
  schemaVersion: { major: 1, minor: 2 } as const,
  openRequestSchema: hostNotificationsSubscribeOpenRequestSchema,
  serverFrameSchema: hostNotificationsSubscribeServerFrameSchemaV12,
  clientFrameSchema: hostNotificationsSubscribeClientFrameSchema,
});

/** Additive minor: same open request and client frames; adds the
 * `partitionSnapshot` server frame, which cannot live on the shipped `@1.2`. */
export const hostNotificationsFeedSubscribeV13 = defineStreamRpcContract({
  method: "host.notifications.feed.subscribe",
  schemaVersion: { major: 1, minor: 3 } as const,
  openRequestSchema: hostNotificationsSubscribeOpenRequestSchema,
  serverFrameSchema: hostNotificationsSubscribeServerFrameSchemaV13,
  clientFrameSchema: hostNotificationsSubscribeClientFrameSchema,
});

/**
 * `@1.4` keeps the released `@1.3` request and frame kinds. Only the entry
 * union widens to {@link hostNotificationEntrySchemaV23}.
 */
export const hostNotificationsFeedSubscribeV14 = defineStreamRpcContract({
  method: "host.notifications.feed.subscribe",
  schemaVersion: { major: 1, minor: 4 } as const,
  openRequestSchema: hostNotificationsSubscribeOpenRequestSchema,
  serverFrameSchema: hostNotificationsSubscribeServerFrameSchemaV14,
  clientFrameSchema: hostNotificationsSubscribeClientFrameSchema,
});

/** Additive minor: `@1.4`'s open request and server frames; the client may
 * send `cloudLanePresence`. Negotiated, so a client sends it only to a host
 * that offers `@1.5`. */
export const hostNotificationsFeedSubscribeV15 = defineStreamRpcContract({
  method: "host.notifications.feed.subscribe",
  schemaVersion: { major: 1, minor: 5 } as const,
  openRequestSchema: hostNotificationsSubscribeOpenRequestSchema,
  serverFrameSchema: hostNotificationsSubscribeServerFrameSchemaV14,
  clientFrameSchema: hostNotificationsSubscribeClientFrameSchemaV15,
});

/** Additive minor: `@1.5`'s open request and client frames; the entry union
 * widens by the five environments-redesign arms, which cannot join `@1.4` or
 * `@1.5`, both on staging. */
export const hostNotificationsFeedSubscribeV16 = defineStreamRpcContract({
  method: "host.notifications.feed.subscribe",
  schemaVersion: { major: 1, minor: 6 } as const,
  openRequestSchema: hostNotificationsSubscribeOpenRequestSchema,
  serverFrameSchema: hostNotificationsSubscribeServerFrameSchemaV16,
  clientFrameSchema: hostNotificationsSubscribeClientFrameSchemaV15,
});

export const hostNotificationsFeedSubscribeV17 = defineStreamRpcContract({
  method: "host.notifications.feed.subscribe",
  schemaVersion: { major: 1, minor: 7 } as const,
  openRequestSchema: hostNotificationsSubscribeOpenRequestSchema,
  serverFrameSchema: hostNotificationsSubscribeServerFrameSchemaV17,
  clientFrameSchema: hostNotificationsSubscribeClientFrameSchemaV15,
});

/** Additive minor: `@1.7`'s open request and client frames; the entry union
 * widens by `feedback.drafted`, which cannot join `@1.7`, on staging. */
export const hostNotificationsFeedSubscribeV18 = defineStreamRpcContract({
  method: "host.notifications.feed.subscribe",
  schemaVersion: { major: 1, minor: 8 } as const,
  openRequestSchema: hostNotificationsSubscribeOpenRequestSchema,
  serverFrameSchema: hostNotificationsSubscribeServerFrameSchemaV18,
  clientFrameSchema: hostNotificationsSubscribeClientFrameSchemaV15,
});

/** Additive minor: `@1.8`'s server frames, plus the `copyDelta` server frame;
 * `cloudLanePresence` carries `copyVersion`, the feed version of the reader's
 * cloud copy, and the open request carries the report as it stands at open.
 * While that reader's lane does not serve, a host serves it the rows that may
 * differ from that copy instead of the complete projection. A frame kind
 * cannot join `@1.8`, on staging. */
export const hostNotificationsFeedSubscribeV19 = defineStreamRpcContract({
  method: "host.notifications.feed.subscribe",
  schemaVersion: { major: 1, minor: 9 } as const,
  openRequestSchema: hostNotificationsSubscribeOpenRequestSchemaV19,
  serverFrameSchema: hostNotificationsSubscribeServerFrameSchemaV19,
  clientFrameSchema: hostNotificationsSubscribeClientFrameSchemaV19,
});

/** Additive minor: `@1.9`'s open request, client frames and frame kinds;
 * every summary carries `bySeverity`. */
export const hostNotificationsFeedSubscribeV110 = defineStreamRpcContract({
  method: "host.notifications.feed.subscribe",
  schemaVersion: { major: 1, minor: 10 } as const,
  openRequestSchema: hostNotificationsSubscribeOpenRequestSchemaV19,
  serverFrameSchema: hostNotificationsSubscribeServerFrameSchemaV110,
  clientFrameSchema: hostNotificationsSubscribeClientFrameSchemaV19,
});

/** Additive minor: `@1.10`'s open request, client frames and frame kinds; the
 * entry union widens by `request.opened`. */
export const hostNotificationsFeedSubscribeV111 = defineStreamRpcContract({
  method: "host.notifications.feed.subscribe",
  schemaVersion: { major: 1, minor: 11 } as const,
  openRequestSchema: hostNotificationsSubscribeOpenRequestSchemaV19,
  serverFrameSchema: hostNotificationsSubscribeServerFrameSchemaV111,
  clientFrameSchema: hostNotificationsSubscribeClientFrameSchemaV19,
});

/** Additive minor: `@1.11`'s open request, client frames and frame kinds; the
 * entry union widens by `bot.service` and `bot.told`. */
export const hostNotificationsFeedSubscribeV112 = defineStreamRpcContract({
  method: "host.notifications.feed.subscribe",
  schemaVersion: { major: 1, minor: 12 } as const,
  openRequestSchema: hostNotificationsSubscribeOpenRequestSchemaV19,
  serverFrameSchema: hostNotificationsSubscribeServerFrameSchemaV112,
  clientFrameSchema: hostNotificationsSubscribeClientFrameSchemaV19,
});

export const hostNotificationsIndicatorStateV10 = defineRpcContract({
  method: "host.notifications.indicatorState",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostNotificationsIndicatorStateRequestSchema,
  responseSchema: hostNotificationsIndicatorStateResponseSchemaV10,
});

/**
 * `@1.1` carries BOTH of the bumps that landed on this method independently:
 * the local-home request selector (`home`, `chatEpicIds`) and the `pendingFork`
 * response flag. They arrived on different branches, each bumping 1.0 -> 1.1 on
 * its own axis - one on the request, one on the response - so the merged minor
 * is their union rather than either one. Two `@1.1` definitions of one method
 * cannot both be registered, and picking one would silently drop the other's
 * field from the wire.
 */
export const hostNotificationsIndicatorStateV11 = defineRpcContract({
  method: "host.notifications.indicatorState",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: hostNotificationsIndicatorStateRequestSchemaV11,
  responseSchema: hostNotificationsIndicatorStateResponseSchemaV11,
});

/** `@1.2` adds each entity's `unreadCount` and the answer's `complete`; the
 * request is `@1.1`'s. */
export const hostNotificationsIndicatorStateV12 = defineRpcContract({
  method: "host.notifications.indicatorState",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: hostNotificationsIndicatorStateRequestSchemaV11,
  responseSchema: hostNotificationsIndicatorStateResponseSchemaV12,
});

/** `@1.3` adds each entity's `unreadWorthReading`; the request is `@1.1`'s. */
export const hostNotificationsIndicatorStateV13 = defineRpcContract({
  method: "host.notifications.indicatorState",
  schemaVersion: { major: 1, minor: 3 } as const,
  requestSchema: hostNotificationsIndicatorStateRequestSchemaV11,
  responseSchema: hostNotificationsIndicatorStateResponseSchema,
});

/**
 * The bare name is the LATEST, which is the convention the rest of this file
 * and the incoming mainline both use. Kept as an alias rather than another
 * `defineRpcContract` so there is exactly one object per version: a second one
 * would be a distinct contract instance for the same version, and the
 * registry's `typeof` entries would then disagree about which is canonical.
 */
export const hostNotificationsIndicatorState =
  hostNotificationsIndicatorStateV13;

/**
 * A v1.0 peer predates fork indicators. Default the new pending-class flag to
 * false so a newer renderer keeps its sidebar fully functional against an
 * older host rather than treating field absence as a malformed response.
 *
 * The request half stays identity: `@1.1` only ADDS optional selectors, so a
 * v1.0 request is already a well-formed v1.1 one.
 */
// Target the frozen V11 contract. The live alias would move this V10 to
// V11 upgrade to a later minor.
export const hostNotificationsIndicatorStateUpgradeV10ToV11 = defineUpgradePath<
  typeof hostNotificationsIndicatorStateV10,
  typeof hostNotificationsIndicatorStateV11
>({
  from: hostNotificationsIndicatorStateV10.schemaVersion,
  to: hostNotificationsIndicatorStateV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    epics: addPendingForkDefault(response.epics),
    chats: addPendingForkDefault(response.chats),
  }),
});

function addPendingForkDefault(
  states: Readonly<Record<string, HostNotificationsIndicatorStateV10>>,
): Record<string, HostNotificationsIndicatorStateV11> {
  return Object.fromEntries(
    Object.entries(states).map(([id, state]) => [
      id,
      { ...state, pendingFork: false },
    ]),
  );
}

/**
 * A v1.1 peer did not count. Its entities say `unreadCount: null`, which a
 * client reads as "draw the flags", never as zero: a zero would hide an
 * unread entity the flags still light. Nor did it say whether it answered its
 * whole origin, so `complete` is `null`.
 */
export const hostNotificationsIndicatorStateUpgradeV11ToV12 = defineUpgradePath<
  typeof hostNotificationsIndicatorStateV11,
  typeof hostNotificationsIndicatorStateV12
>({
  from: hostNotificationsIndicatorStateV11.schemaVersion,
  to: hostNotificationsIndicatorStateV12.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    epics: addUnknownUnreadCount(response.epics),
    chats: addUnknownUnreadCount(response.chats),
    complete: null,
  }),
});

function addUnknownUnreadCount(
  states: Readonly<Record<string, HostNotificationsIndicatorStateV11>>,
): Record<string, HostNotificationsIndicatorStateV12> {
  return Object.fromEntries(
    Object.entries(states).map(([id, state]) => [
      id,
      { ...state, unreadCount: null },
    ]),
  );
}

/**
 * A v1.2 peer did not say which unread rows are worth reading. Its entities
 * say `unreadWorthReading: null`, never `false`: a `false` would take the
 * highlight from an unread answer that `unreadDone` still lights.
 */
export const hostNotificationsIndicatorStateUpgradeV12ToV13 = defineUpgradePath<
  typeof hostNotificationsIndicatorStateV12,
  typeof hostNotificationsIndicatorStateV13
>({
  from: hostNotificationsIndicatorStateV12.schemaVersion,
  to: hostNotificationsIndicatorStateV13.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    epics: addUnknownWorthReading(response.epics),
    chats: addUnknownWorthReading(response.chats),
    complete: response.complete,
  }),
});

function addUnknownWorthReading(
  states: Readonly<Record<string, HostNotificationsIndicatorStateV12>>,
): Record<string, HostNotificationsIndicatorState> {
  return Object.fromEntries(
    Object.entries(states).map(([id, state]) => [
      id,
      { ...state, unreadWorthReading: null },
    ]),
  );
}
