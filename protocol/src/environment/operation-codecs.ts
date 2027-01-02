import { directoryAuthorizedLookupSchema } from "./directory-requests";
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  actorSchema,
  bindingSchema,
  capabilitiesSchema,
  counterSchema as count,
  directoryEntrySchema,
  environmentKeySchema as environmentId,
  environmentTargetSchema,
  environmentVersionSchema as version,
  type EnvironmentVersion,
  ownerSchema,
  referenceSchema as id,
  revisionSchema as revision,
  targetedOperationSchema as operation,
} from "./multi-environment";
import type * as Wire from "./environment-operations";

const ids = lazySchema(() => z.array(id));
export const statusRequestSchema = lazySchema(() =>
  operation.omit({ target: true }),
) satisfies z.ZodType<Wire.StatusRequest>;
const applied = lazySchema(() =>
  z.strictObject({
    operationId: id,
    kind: z.literal("applied"),
    receiptId: id,
    effectIds: ids,
  }),
);
export const ownerCapabilitiesSchema = lazySchema(() =>
  z.strictObject({
    owner: ownerSchema,
    directoryRevision: revision,
    capabilities: capabilitiesSchema,
  }),
) satisfies z.ZodType<Wire.OwnerCapabilities>;
export const rosterMemberSchema = lazySchema(() =>
  z.strictObject({
    seatId: id,
    memberId: id,
    name: id.optional(),
    teamRole: id,
    role: id,
    provenance: z.enum(["inherited", "explicit", "snapshot"]),
  }),
) satisfies z.ZodType<Wire.RosterMember>;
export const environmentCreateDraftSchema = lazySchema(() =>
  statusRequestSchema.extend({
    owner: ownerSchema,
    expectedDirectoryRevision: revision,
    name: id,
    audience: directoryEntrySchema.shape.audience,
    chosen: z.array(
      rosterMemberSchema.pick({ seatId: true, memberId: true, role: true }),
    ),
    copyFrom: version.nullable(),
    initialLimit: revision.nullable(),
  }),
) satisfies z.ZodType<Wire.EnvironmentCreateDraft>;
export const environmentCreateSchema = lazySchema(() =>
  environmentCreateDraftSchema.extend({ previewRef: id }),
) satisfies z.ZodType<Wire.EnvironmentCreate>;
const sharedName = lazySchema(() =>
  z.strictObject({
    kind: z.enum(["secret", "variable", "connector", "profile", "skill"]),
    name: id,
  }),
);
export const environmentCreatePreviewSchema = lazySchema(() =>
  z.strictObject({
    operationId: id,
    previewRef: id,
    everywhere: z.array(sharedName),
    shared: z.array(sharedName),
    copied: z.array(
      z.enum([
        "models",
        "providers",
        "selectionGuide",
        "approval",
        "safety",
        "sandbox",
        "shell",
        "setupScript",
      ]),
    ),
    peopleCount: count,
    roleCounts: z.record(id, count),
    capabilities: capabilitiesSchema,
  }),
) satisfies z.ZodType<Wire.EnvironmentCreatePreview>;
export const environmentCreatedSchema = lazySchema(() =>
  applied.extend({ environmentId }),
) satisfies z.ZodType<Wire.EnvironmentCreated>;

const requestState = lazySchema(() =>
  z.enum(["pending", "cancelled", "declined", "expired"]),
);
const discovery = lazySchema(() =>
  z.strictObject({ environmentId, name: id, capabilities: capabilitiesSchema }),
);
export const discoverySchema = lazySchema(() =>
  z.discriminatedUnion("ownRequest", [
    discovery.extend({
      ownRequest: z.literal("eligible"),
      ownRequestId: z.null(),
    }),
    discovery.extend({
      ownRequest: z.enum([...requestState.options, "approved"]),
      ownRequestId: id,
    }),
  ]),
) satisfies z.ZodType<Wire.Discovery>;
const action = lazySchema(() => statusRequestSchema.extend({ environmentId }));
export const discoveryActionSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    action.extend({ kind: z.literal("askToJoin") }),
    action.extend({ kind: z.literal("cancelRequest"), requestId: id }),
    action.extend({
      kind: z.literal("setSpendLimit"),
      spendPolicyRevision: revision,
      limit: revision.nullable(),
    }),
    action.extend({ kind: z.literal("appointEditor"), seatId: id }),
  ]),
) satisfies z.ZodType<Wire.DiscoveryAction>;

export const monthlyTotalsSchema = lazySchema(() =>
  z.strictObject({
    countedFromUtc: z.iso.date().optional(),
    monthUtc: z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/u),
    resetAtMs: count,
    total: revision,
    sandboxes: revision,
    models: revision,
    storage: revision,
    limit: revision.nullable(),
    postingRevision: revision,
    spendPolicyRevision: revision,
  }),
) satisfies z.ZodType<Wire.MonthlyTotals>;
export const spendSummarySchema = lazySchema(() => {
  const spend = { peopleCount: count, spend: monthlyTotalsSchema };
  const [eligible, requested] = discoverySchema.options;
  return z.discriminatedUnion("ownRequest", [
    eligible.extend(spend),
    requested.extend(spend),
  ]);
}) satisfies z.ZodType<Wire.SpendSummary>;
export const directoryLookupSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    directoryAuthorizedLookupSchema,
    z.strictObject({ kind: z.literal("discoverable"), entry: discoverySchema }),
    z.strictObject({ kind: z.literal("billing"), entry: spendSummarySchema }),
    z.strictObject({
      kind: z.enum([
        "absent",
        "denied",
        "deleted",
        "ownerMismatch",
        "ambiguous",
        "notFound",
        "unavailable",
        "unsupported",
      ]),
    }),
  ]),
) satisfies z.ZodType<Wire.DirectoryLookup>;
export const cursorScopeSchema = lazySchema(() =>
  z.strictObject({
    viewer: actorSchema,
    filterFingerprint: id,
    order: id,
    lastId: id,
    snapshot: revision,
    access: z.array(version),
  }),
) satisfies z.ZodType<Wire.CursorScope>;
export const historyEntrySchema = lazySchema(() =>
  z.strictObject({
    eventId: id,
    title: id.optional(),
    detail: id.optional(),
    itemId: id.optional(),
    operationId: id,
    actorRef: id.nullable(),
    action: id,
    atMs: count,
    visibleChanges: z.array(
      z.strictObject({
        environmentId,
        before: revision.nullable(),
        after: revision.nullable(),
      }),
    ),
  }),
) satisfies z.ZodType<Wire.HistoryEntry>;
export const environmentCountsSchema = lazySchema(() =>
  z.strictObject({
    environmentId,
    peopleCount: count,
    computerCount: count.nullable(),
    directoryRevision: revision,
  }),
) satisfies z.ZodType<Wire.EnvironmentCounts>;
export const rosterChangeSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    operation.extend({ kind: z.literal("leave") }),
    operation.extend({ kind: z.literal("remove"), seatId: id }),
    operation.extend({ kind: z.enum(["add", "role"]), seatId: id, role: id }),
    operation.extend({
      kind: z.literal("audience"),
      audience: z.enum(["everyone", "chosen"]),
    }),
  ]),
) satisfies z.ZodType<Wire.RosterChange>;
export const rosterConfirmationSchema = lazySchema(() =>
  z.strictObject({
    change: rosterChangeSchema,
    previewRef: id,
    lastEditorConfirmed: z.boolean(),
  }),
) satisfies z.ZodType<Wire.RosterConfirmation>;
export const rosterPreviewSchema = lazySchema(() =>
  z.strictObject({
    operation,
    audience: z.enum(["everyone", "chosen"]),
    members: z.array(rosterMemberSchema),
    peopleCount: count,
    computerCount: count,
    roleCounts: z.record(id, count),
    futureSeats: z.boolean(),
    previewRef: id,
    lastEditorConfirmationRequired: z.boolean(),
    joiningRoleCounts: z.record(id, count),
    changedSeatIds: ids,
    affectedInviteIds: ids,
    capabilities: capabilitiesSchema,
  }),
) satisfies z.ZodType<Wire.RosterPreview>;
export const inviteChoiceSchema = lazySchema(() =>
  z.strictObject({
    invitationId: id,
    seatId: id,
    authorizer: actorSchema,
    destination: version,
    lockedDefault: z.boolean(),
    intent: z.enum(["automatic", "explicit"]),
    role: id,
  }),
) satisfies z.ZodType<Wire.InviteChoice>;
const invite = lazySchema(() =>
  z.strictObject({ invitationId: id, seatId: id, environmentId }),
);
export const inviteResultSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    invite.extend({ kind: z.literal("landed"), role: id }),
    invite.extend({
      kind: z.literal("omitted"),
      reason: z.enum([
        "audienceChanged",
        "authorizerLostAccess",
        "seatReplaced",
        "confirmationRequired",
        "expired",
      ]),
    }),
  ]),
) satisfies z.ZodType<Wire.InviteResult>;
const invitationChoices = lazySchema(() =>
  z
    .array(
      inviteChoiceSchema.pick({
        destination: true,
        role: true,
        intent: true,
        lockedDefault: true,
      }),
    )
    .refine(
      (choices) =>
        new Set(choices.map(({ destination }) => destination.environmentId))
          .size === choices.length,
    ),
);
const invitationBase = lazySchema(() =>
  statusRequestSchema.extend({
    teamId: id,
    expectedDirectoryRevision: revision,
  }),
);
function sameTeam(
  teamId: string,
  choices: readonly { destination: EnvironmentVersion }[],
): boolean {
  return choices.every(
    ({ destination }) =>
      destination.owner.kind === "team" && destination.owner.teamId === teamId,
  );
}
export const environmentInvitationSchema = lazySchema(() =>
  invitationBase
    .extend({ choices: invitationChoices })
    .refine(({ teamId, choices }) => sameTeam(teamId, choices)),
) satisfies z.ZodType<Wire.EnvironmentInvitation>;
export const environmentInviteRequestSchema = lazySchema(() =>
  invitationBase
    .extend({
      recipients: z
        .array(
          z.strictObject({
            email: id,
            role: z.enum(["ADMIN", "EDITOR", "VIEWER"]),
            choices: invitationChoices,
          }),
        )
        .min(1),
      paymentMethodId: id.nullable(),
    })
    .refine(({ teamId, recipients }) =>
      recipients.every(({ choices }) => sameTeam(teamId, choices)),
    ),
) satisfies z.ZodType<Wire.EnvironmentInviteRequest>;
export const environmentInviteOptionsSchema = lazySchema(() =>
  z
    .strictObject({
      teamId: id,
      directoryRevision: revision,
      options: z.array(
        z.strictObject({
          destination: version,
          name: id,
          automatic: z.boolean(),
          editable: z.boolean(),
        }),
      ),
    })
    .refine(({ teamId, options }) => sameTeam(teamId, options)),
) satisfies z.ZodType<Wire.EnvironmentInviteOptions>;
const pendingInvitation = lazySchema(() =>
  invite.omit({ environmentId: true }).extend({ teamId: id }),
);
export const environmentPendingInvitationSchema = lazySchema(() =>
  pendingInvitation.extend({
    teamName: id,
    role: z.enum(["admin", "editor", "viewer"]),
    paidPlan: z.boolean(),
  }),
) satisfies z.ZodType<Wire.EnvironmentPendingInvitation>;
export const environmentAcceptRequestSchema = lazySchema(() =>
  statusRequestSchema.extend(pendingInvitation.shape),
) satisfies z.ZodType<Wire.EnvironmentAcceptRequest>;
export const invitationLandingSchema = lazySchema(() =>
  pendingInvitation
    .extend({ results: z.array(inviteResultSchema) })
    .refine(({ invitationId, seatId, results }) =>
      results.every(
        (result) =>
          result.invitationId === invitationId && result.seatId === seatId,
      ),
    ),
) satisfies z.ZodType<Wire.InvitationLanding>;
const join = lazySchema(() =>
  z.strictObject({
    requestId: id,
    seatId: id,
    environmentId,
    name: id.optional(),
  }),
);
export const joinRequestSchema = lazySchema(() =>
  z.discriminatedUnion("state", [
    join.extend({ state: z.literal("approved"), role: id }),
    join.extend({ state: requestState }),
  ]),
) satisfies z.ZodType<Wire.JoinRequest>;
export const accessLossSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.enum(["membershipLost", "denied"]),
      join: discoverySchema.nullable(),
    }),
    z.strictObject({
      kind: z.enum([
        "seatLost",
        "demoted",
        "hostDeparted",
        "unavailable",
        "deleted",
        "moved",
      ]),
    }),
  ]),
) satisfies z.ZodType<Wire.AccessLoss>;
const outcome = lazySchema(() => z.strictObject({ operationId: id }));
export const operationOutcomeSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    applied,
    outcome.extend({
      kind: z.enum(["cancelled", "confirmedNotApplied"]),
      receiptId: id,
    }),
    outcome.extend({ kind: z.enum(["pending", "pendingRecovery", "unknown"]) }),
    outcome.extend({ kind: z.literal("stalePreview"), changed: ids }),
    outcome.extend({
      kind: z.literal("upgradeRequired"),
      capability: id,
      minimumVersion: id,
    }),
    outcome.extend({ kind: z.literal("denied"), loss: accessLossSchema }),
    outcome.extend({
      kind: z.literal("spendLimit"),
      totals: monthlyTotalsSchema,
      remaining: revision,
      overshoot: revision,
      contacts: ids,
    }),
    outcome.extend({
      kind: z.enum([
        "authorityUnavailable",
        "intentConflict",
        "bindingMismatch",
        "moveRequired",
        "nameConflict",
        "lastRequiredRole",
        "vacancyFilled",
        "alreadyAnswered",
        "staleCursor",
        "staleSeat",
        "undoConflict",
        "collision",
        "reauthorizationRequired",
        "taskLimit",
        "wallet",
        "allowance",
        "totalsUnavailable",
        "privateBlocker",
      ]),
    }),
  ]),
) satisfies z.ZodType<Wire.OperationOutcome>;

export const environmentStatusSchema = lazySchema(() =>
  z.union([environmentCreatedSchema, operationOutcomeSchema]),
);
export const environmentRenameSchema = lazySchema(() =>
  operation.extend({ name: id }),
) satisfies z.ZodType<Wire.EnvironmentRename>;
export const environmentDeleteSchema = lazySchema(() =>
  operation.extend({ checklistRevision: revision }),
) satisfies z.ZodType<Wire.EnvironmentDelete>;
export const requestAnswerSchema = lazySchema(() =>
  z.discriminatedUnion("answer", [
    operation.extend({ requestId: id, answer: z.literal("approve"), role: id }),
    operation.extend({ requestId: id, answer: z.literal("decline") }),
  ]),
) satisfies z.ZodType<Wire.RequestAnswer>;
export const discoveryListSchema = lazySchema(() => z.array(discoverySchema));
export const environmentCountsListSchema = lazySchema(() =>
  z.array(environmentCountsSchema),
);
export const rosterListSchema = lazySchema(() => z.array(rosterMemberSchema));
export const joinRequestListSchema = lazySchema(() =>
  z.array(joinRequestSchema),
);

export const installTargetSchema = lazySchema(() =>
  z.strictObject({
    tokenId: id,
    minter: actorSchema,
    target: version,
    expiresAtMs: count,
  }),
) satisfies z.ZodType<Wire.InstallTarget>;
export { peerGrantSchema } from "./standing";
export const computerMoveSchema = lazySchema(() =>
  z.strictObject({
    operation,
    acceptanceId: id,
    source: bindingSchema,
    sourceVersion: version,
    destinationMode: bindingSchema.shape.mode,
    planVersion: count,
    planHash: id,
    manifestHash: id,
    snapshotHash: id,
    itemRevision: revision,
    skillRevision: revision,
    overrideRevision: revision,
    giver: z
      .strictObject({ givenByUserId: id, givenAtSharingGeneration: count })
      .nullable(),
    disclosure: z.strictObject({
      users: ids,
      files: ids,
      settings: ids,
      credentials: ids,
      stoppedChats: ids,
    }),
  }),
) satisfies z.ZodType<Wire.ComputerMove>;
const placement = lazySchema(() => outcome.extend({ acceptanceId: id }));
export const placementIntentSchema = lazySchema(() =>
  z.strictObject({
    operationId: id,
    acceptanceId: id,
    source: bindingSchema,
    destinationMode: bindingSchema.shape.mode,
    destination: environmentTargetSchema,
  }),
) satisfies z.ZodType<Wire.PlacementIntent>;
export const placementStatusSchema = lazySchema(() =>
  z.discriminatedUnion("state", [
    placement.extend({
      state: z.enum([
        "acceptanceNeeded",
        "draining",
        "cancelled",
        "pendingRecovery",
        "ineligible",
      ]),
    }),
    placement.extend({
      state: z.enum(["committedCurrent", "committedSuperseded"]),
      decisionId: id,
      receiptId: id,
      result: bindingSchema,
      current: bindingSchema,
    }),
  ]),
) satisfies z.ZodType<Wire.PlacementStatus>;

export const taskHomeSchema = lazySchema(() =>
  z.strictObject({
    taskId: id,
    homeEnvironmentId: environmentId,
    homeRevision: revision,
  }),
) satisfies z.ZodType<Wire.TaskHome>;
const create = lazySchema(() =>
  z.strictObject({
    operation,
    itemId: id,
    taskId: id,
    type: z.enum(["epic", "phase"]),
    parent: taskHomeSchema.nullable(),
    execution: bindingSchema.nullable(),
    payerId: id,
    confirmationRef: id,
    creationId: id.nullable(),
  }),
);
export const taskCreateSchema = lazySchema(() =>
  z.union([
    create.extend({ receiverNamespace: z.null(), restoreEpoch: z.null() }),
    create.extend({ receiverNamespace: id, restoreEpoch: id }),
  ]),
) satisfies z.ZodType<Wire.TaskCreate>;
export const taskRowSchema = lazySchema(() =>
  z.strictObject({
    home: taskHomeSchema,
    origin: z.enum(["environment", "shared", "local"]),
    owner: ownerSchema,
    name: z.string(),
    title: z.string(),
    snippet: z.string().nullable(),
    chatId: id.nullable(),
    botId: id.nullable(),
    pinned: z.boolean(),
    activityAtMs: count,
  }),
) satisfies z.ZodType<Wire.TaskRow>;
export const taskPageSchema = lazySchema(() =>
  z.strictObject({
    rows: z.array(taskRowSchema),
    count,
    facets: z.record(id, count),
    nextCursor: id.nullable(),
  }),
) satisfies z.ZodType<Wire.TaskPage>;
export const taskMoveSchema = lazySchema(() =>
  z.strictObject({
    operation,
    moveId: id,
    source: version,
    home: taskHomeSchema,
    sharingRevision: revision,
    sourceCapabilities: capabilitiesSchema,
    destinationCapabilities: capabilitiesSchema,
    taskAllowed: z.boolean(),
    receiver: bindingSchema,
    canAdopt: z.boolean(),
    transfer: z.enum(["personalInPlace", "teamSibling", "crossOwner"]),
    dependencyFingerprint: id,
    changedReaders: ids,
    previousAudienceSize: count.optional(),
    gainedReaders: ids.optional(),
    lostReaders: ids.optional(),
    bots: z.array(z.strictObject({ chatId: id, name: id })).optional(),
    channels: z
      .array(z.strictObject({ chatId: id, label: id, provider: id }))
      .optional(),
    chats: ids,
    retainedShares: ids,
    pausedBots: ids,
    pausedChannels: ids,
    setup: ids,
    excludedSandboxes: ids,
    payerId: id,
  }),
) satisfies z.ZodType<Wire.TaskMove>;
const move = lazySchema(() => outcome.extend({ moveId: id }));
export const taskMoveStatusSchema = lazySchema(() =>
  z.discriminatedUnion("state", [
    move.extend({
      state: z.enum(["blocked", "frozen", "decisionPending", "cancelled"]),
    }),
    move.extend({
      state: z.enum(["adoptionPending", "ready"]),
      receiptId: id,
      home: taskHomeSchema,
      receiver: bindingSchema,
      chats: z.array(
        z.strictObject({ chatId: id, epoch: revision, adopted: z.boolean() }),
      ),
    }),
  ]),
) satisfies z.ZodType<Wire.TaskMoveStatus>;
export const sendPreviewRequestSchema = lazySchema(() =>
  z.union([
    z.strictObject({ operation, hostId: id, sandboxShape: z.null() }),
    z.strictObject({ operation, hostId: z.null(), sandboxShape: id }),
  ]),
) satisfies z.ZodType<Wire.SendPreviewRequest>;
export const sendPreviewSchema = lazySchema(() =>
  z
    .strictObject({
      operation,
      selected: version,
      implied: version,
      execution: bindingSchema.nullable(),
      hostName: id,
      location: id,
      audience: directoryEntrySchema.shape.audience,
      readerCount: count,
      readers: z.string(),
      payerId: id,
      payerName: id,
      quote: z
        .strictObject({ shape: id, pricePerHour: id, currency: id })
        .nullable(),
      totals: monthlyTotalsSchema,
      remaining: revision.nullable(),
      expiresAtMs: count,
      confirmationRef: id,
    })
    .refine((value) => value.execution !== null || value.quote !== null),
) satisfies z.ZodType<Wire.SendPreview>;
export const draftPlacementSchema = lazySchema(() =>
  z.strictObject({
    actor: actorSchema,
    windowId: id,
    draftId: id,
    generation: revision,
    home: taskHomeSchema.nullable(),
    target: version,
    execution: bindingSchema.nullable(),
    payerId: id,
    priorRoute: id,
  }),
) satisfies z.ZodType<Wire.DraftPlacement>;
export const checklistSchema = lazySchema(() =>
  z.strictObject({
    target: version,
    isDefault: z.boolean(),
    revision,
    state: z.enum(["occupied", "closing", "ready", "deleted"]),
    blockers: z.array(
      z.strictObject({
        dependencyId: id,
        label: id.optional(),
        type: id.optional(),
        destination: id.optional(),
        kind: z.enum([
          "task",
          "bot",
          "computer",
          "sandbox",
          "automation",
          "build",
          "storage",
          "item",
          "rule",
          "install",
          "keeper",
          "pendingWork",
        ]),
        count,
        actions: ids,
      }),
    ),
    survivingShares: ids,
  }),
) satisfies z.ZodType<Wire.Checklist>;

export const environmentCandidatesSchema = lazySchema(() =>
  z.array(
    rosterMemberSchema
      .pick({ seatId: true, memberId: true, teamRole: true })
      .extend({ name: id, environmentNames: ids }),
  ),
) satisfies z.ZodType<readonly Wire.EnvironmentCandidate[]>;
