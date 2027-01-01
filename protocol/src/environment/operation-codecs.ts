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
  environmentVersionSchema as version,
  ownerSchema,
  referenceSchema as id,
  revisionSchema as revision,
  targetedOperationSchema as operation,
} from "./multi-environment";
import type * as Wire from "./environment-operations";

const ids = lazySchema(() => z.array(id));
const identity = lazySchema(() => operation.omit({ target: true }));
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
    teamRole: id,
    role: id,
    provenance: z.enum(["inherited", "explicit", "snapshot"]),
  }),
) satisfies z.ZodType<Wire.RosterMember>;
export const environmentCreateSchema = lazySchema(() =>
  identity.extend({
    owner: ownerSchema,
    expectedDirectoryRevision: revision,
    name: id,
    audience: directoryEntrySchema.shape.audience,
    chosen: z.array(
      rosterMemberSchema.pick({ seatId: true, memberId: true, role: true }),
    ),
    copyFrom: version.nullable(),
  }),
) satisfies z.ZodType<Wire.EnvironmentCreate>;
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
const action = lazySchema(() => identity.extend({ environmentId }));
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
export const rosterPreviewSchema = lazySchema(() =>
  z.strictObject({
    operation,
    audience: z.enum(["everyone", "chosen"]),
    members: z.array(rosterMemberSchema),
    peopleCount: count,
    computerCount: count,
    roleCounts: z.record(id, count),
    futureSeats: z.boolean(),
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
const join = lazySchema(() =>
  z.strictObject({ requestId: id, seatId: id, environmentId }),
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
export const sendPreviewSchema = lazySchema(() =>
  z.strictObject({
    operation,
    selected: version,
    implied: version,
    execution: bindingSchema,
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
  }),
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
