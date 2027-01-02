import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  actorSchema,
  sameOwner,
  bindingSchema,
  capabilitiesSchema,
  ownerSchema,
  counterSchema,
  environmentKeySchema as environmentId,
  environmentVersionSchema as target,
  referenceSchema as id,
  revisionSchema as revision,
  targetedOperationSchema as operation,
} from "./multi-environment";
import { monthlyTotalsSchema, taskHomeSchema } from "./operation-codecs";
import type * as Wire from "./environment-settings";
export { monthlyTotalsSchema };

const ids = lazySchema(() => z.array(id));
export const shareScopeSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("here"), environmentId }),
    z.strictObject({
      kind: z.literal("fixed"),
      environmentIds: z.array(environmentId),
    }),
    z.strictObject({ kind: z.literal("includingFuture") }),
  ]),
) satisfies z.ZodType<Wire.ShareScope>;
const skillScope = lazySchema(() =>
  z.union([
    shareScopeSchema,
    z.strictObject({ kind: z.literal("all_users") }),
    z.strictObject({ kind: z.enum(["factory", "bot"]), id }),
  ]),
);
const source = lazySchema(() =>
  z.strictObject({
    sourceId: id,
    version: revision,
    scopeGeneration: revision,
  }),
);
export const settingSourceSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    source.extend({
      kind: z.enum(["secret", "variable", "connector", "profile"]),
      scope: shareScopeSchema,
    }),
    source.extend({ kind: z.literal("skill"), scope: skillScope }),
  ]),
) satisfies z.ZodType<Wire.SettingSource>;
export const settingDestinationSchema = lazySchema(() =>
  z.strictObject({
    target,
    capabilities: capabilitiesSchema,
    key: id,
    os: id.nullable(),
    state: z.enum(["following", "exception", "absent"]),
    itemRevision: revision,
    sourceRevision: revision,
    environmentRevision: revision,
    secretVersion: revision.nullable(),
    grantRevision: revision,
    policyRevision: revision,
    rotationId: id.nullable(),
    denyFloor: revision,
    computers: ids,
    domains: ids,
    sandboxes: ids,
  }),
) satisfies z.ZodType<Wire.SettingDestination>;
export const scopePreviewSchema = lazySchema(() =>
  z.strictObject({
    operation,
    source: settingSourceSchema,
    before: z.array(settingDestinationSchema),
    after: z.array(settingDestinationSchema),
    previousScope: skillScope.nullable(),
    capabilities: capabilitiesSchema,
    conflicts: z.array(
      z.strictObject({
        environmentId,
        kind: z.enum(["name", "wildcard", "os", "profile"]),
      }),
    ),
    inverseOf: id.nullable(),
  }),
) satisfies z.ZodType<Wire.ScopePreview>;
export const itemDeliverySchema = lazySchema(() =>
  z.strictObject({
    binding: bindingSchema,
    incarnation: id,
    requiredRevision: revision,
    appliedRevision: revision.nullable(),
    action: z.enum(["apply", "clear"]),
    receiptId: id.nullable(),
  }),
) satisfies z.ZodType<Wire.ItemDelivery>;
const profile = lazySchema(() =>
  z.strictObject({
    profileId: id,
    referenceRevision: revision,
    delivery: itemDeliverySchema,
  }),
);
export const profileDeliverySchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    profile.extend({
      kind: z.literal("brokerAccess"),
      keeperId: id,
      signInNumber: revision,
      publicationRevision: revision,
    }),
    profile.extend({
      kind: z.literal("profileRecord"),
      provider: z.literal("antigravity-cli"),
      recordRevision: revision,
    }),
  ]),
) satisfies z.ZodType<Wire.ProfileDelivery>;
const destination = lazySchema(() =>
  z.strictObject({ environmentId, name: id, capabilities: capabilitiesSchema }),
);
const installation = lazySchema(() =>
  z.strictObject({
    installationId: id,
    installationGeneration: revision,
    scopeGeneration: revision,
  }),
);
export const connectorInventorySchema = lazySchema(() =>
  z
    .strictObject({
      owner: ownerSchema,
      directoryRevision: revision,
      environmentId: environmentId.nullable(),
      capabilities: capabilitiesSchema,
      destinations: z.array(
        destination.extend({ singleTargetProviders: z.array(id).optional() }),
      ),
      installations: z.array(
        installation.extend({
          provider: id,
          name: id,
          accountLabel: id.nullable(),
          originEnvironmentId: environmentId.nullable(),
          capabilities: capabilitiesSchema,
          scope: z.enum(["fixed", "includingFuture"]),
          usedIn: z.array(destination),
          excluded: z.array(destination),
          available: z.boolean().nullable(),
        }),
      ),
    })
    .refine(
      ({ environmentId: filter, installations }) =>
        new Set(installations.map((row) => row.installationId)).size ===
          installations.length &&
        installations.every((row) => {
          const all = [...row.usedIn, ...row.excluded];
          return (
            new Set(all.map((place) => place.environmentId)).size ===
              all.length &&
            (row.scope === "includingFuture" || row.excluded.length === 0) &&
            row.available ===
              (filter === null
                ? null
                : row.usedIn.some((place) => place.environmentId === filter))
          );
        }),
    ),
) satisfies z.ZodType<Wire.ConnectorInventory>;
const ownerAction = lazySchema(() =>
  operation
    .omit({ target: true })
    .extend({ owner: ownerSchema, expectedDirectoryRevision: revision }),
);
const scopeAction = lazySchema(() => ownerAction.extend(installation.shape));
export const connectorScopeChangeSchema = lazySchema(() =>
  z
    .discriminatedUnion("kind", [
      scopeAction.extend({ kind: z.enum(["exclude", "restore"]), target }),
      scopeAction.extend({ kind: z.literal("includingFuture") }),
      scopeAction.extend({
        kind: z.literal("fixed"),
        add: z.array(environmentId),
        remove: z.array(environmentId),
      }),
    ])
    .refine(
      (change) =>
        change.kind !== "fixed" ||
        new Set([...change.add, ...change.remove]).size ===
          change.add.length + change.remove.length,
    ),
) satisfies z.ZodType<Wire.ConnectorScopeChange>;
export const connectorSetupSchema = lazySchema(() =>
  ownerAction.extend({
    provider: id,
    originEnvironmentId: environmentId.nullable(),
    scope: z.discriminatedUnion("kind", [
      z.strictObject({
        kind: z.literal("fixed"),
        environmentIds: z
          .array(environmentId)
          .min(1)
          .refine((values) => new Set(values).size === values.length),
      }),
      z.strictObject({ kind: z.literal("includingFuture") }),
    ]),
  }),
) satisfies z.ZodType<Wire.ConnectorSetup>;
const setupResult = lazySchema(() =>
  ownerAction.pick({ operationId: true, owner: true }),
);
export const connectorSetupReturnSchema = lazySchema(() =>
  z.discriminatedUnion("status", [
    setupResult.extend({
      status: z.enum(["cancelled", "failed", "expired", "lostAccess"]),
    }),
    setupResult.extend({
      status: z.enum(["available", "duplicate"]),
      installation,
    }),
  ]),
) satisfies z.ZodType<Wire.ConnectorSetupReturn>;
export const connectorAttachmentSchema = lazySchema(() =>
  z.strictObject({
    installationId: id,
    installationGeneration: revision,
    credentialRevision: revision,
    attachmentId: id,
    attachmentGeneration: revision,
    environmentId,
    provider: id,
  }),
) satisfies z.ZodType<Wire.ConnectorAttachment>;
export const listenerSchema = lazySchema(() =>
  z.strictObject({
    ruleId: id,
    ruleRevision: revision,
    botId: id,
    address: id,
    channel: id,
    paused: z.boolean(),
  }),
) satisfies z.ZodType<Wire.Listener>;
export const connectorPreviewSchema = lazySchema(() =>
  z.strictObject({
    operation,
    attachment: connectorAttachmentSchema,
    vendorReach: id,
    available: z.boolean(),
    listeners: z.array(listenerSchema),
    overlaps: z.strictObject({ visibleNames: ids, hiddenCount: counterSchema }),
    cost: id.nullable(),
    affectedBots: ids,
  }),
) satisfies z.ZodType<Wire.ConnectorPreview>;
const callback = lazySchema(() =>
  operation.pick({ operationId: true, target: true }),
);
export const connectorReturnSchema = lazySchema(() =>
  z.union([
    callback.extend({
      status: z.enum(["cancelled", "failed", "expired", "lostAccess"]),
    }),
    callback.extend({
      status: z.enum([
        "available",
        "duplicate",
        "lostAccess",
        "detached",
        "retired",
      ]),
      attachment: connectorAttachmentSchema,
    }),
  ]),
) satisfies z.ZodType<Wire.ConnectorReturn>;

export function egressPolicySchema<Rule>(
  rule: z.ZodType<Rule>,
): z.ZodType<Wire.EgressPolicy<Rule>> {
  return z.strictObject({
    target,
    rules: z.array(rule),
    capabilities: capabilitiesSchema,
    expectedRevision: revision,
    committedRevision: revision.nullable(),
    delivery: z.enum(["pending", "applied", "conflict"]),
  });
}
export const spendViewSchema = lazySchema(() =>
  z.strictObject({
    target,
    totals: monthlyTotalsSchema,
    payerId: id,
    remaining: revision.nullable(),
    overshoot: revision,
    contacts: ids,
    capabilities: capabilitiesSchema,
    thresholds: z.array(z.literal([80, 100])),
    state: z.enum([
      "below",
      "warned",
      "reached",
      "draining",
      "asleep",
      "resumeFailed",
    ]),
    schedulesWaiting: z.boolean(),
  }),
) satisfies z.ZodType<Wire.SpendView>;
const work = lazySchema(() =>
  z.strictObject({ workId: id, admissionId: id, stopEpisode: revision }),
);
export const workContextRequestSchema = lazySchema(() =>
  z.strictObject({ taskId: id, chatId: id, hostId: id }),
) satisfies z.ZodType<Wire.WorkContextRequest>;
export const taskActorSchema = lazySchema(() =>
  z.strictObject({ kind: z.literal("task"), taskId: id, hostId: id }),
) satisfies z.ZodType<Wire.TaskActor>;
const turnActorSchema = lazySchema(() =>
  z.union([actorSchema, taskActorSchema]),
);

export function matchesTaskBinding(
  actor: Wire.TaskActor,
  target: Wire.WorkContext["target"],
  binding: Wire.WorkContext["binding"],
): boolean {
  return (
    actor.hostId === binding.hostId &&
    binding.environmentId === target.environmentId &&
    binding.generation === target.generation &&
    sameOwner(binding.owner, target.owner) &&
    binding.movingAcceptanceId === null &&
    (binding.kind !== "sandbox" || binding.registrationGen !== undefined)
  );
}

export function matchesTurnContext({
  actor,
  home,
  target,
  binding,
}: Wire.WorkContext): boolean {
  return (
    !("kind" in actor) ||
    (actor.taskId === home.taskId &&
      home.homeEnvironmentId === target.environmentId &&
      matchesTaskBinding(actor, target, binding))
  );
}

export const workContextSchema = lazySchema(() =>
  z
    .strictObject({
      home: taskHomeSchema,
      actor: turnActorSchema,
      target,
      binding: bindingSchema,
    })
    .refine(matchesTurnContext),
) satisfies z.ZodType<Wire.WorkContext>;
export const workStartSchema = lazySchema(() =>
  z
    .strictObject({
      operation: operation.extend({ actor: turnActorSchema }),
      workId: id,
      workerIncarnation: id,
      binding: bindingSchema,
      home: taskHomeSchema,
      chatId: id,
    })
    .refine(({ operation: { actor, target }, binding, home }) =>
      matchesTurnContext({ actor, target, binding, home }),
    ),
) satisfies z.ZodType<Wire.WorkStart>;
export const workFinishSchema = lazySchema(() =>
  z.strictObject({ start: workStartSchema, stopEpisode: revision }),
) satisfies z.ZodType<Wire.WorkFinish>;
export const workStatusSchema = lazySchema(() =>
  z.discriminatedUnion("state", [
    work.extend({
      state: z.enum(["pending", "denied", "cancelled", "lost", "finished"]),
    }),
    work.extend({ state: z.literal("active"), workerIncarnation: id }),
  ]),
) satisfies z.ZodType<Wire.WorkStatus>;

const settingKey = lazySchema(() =>
  z.strictObject({ kind: id, key: id, os: z.string(), itemRevision: revision }),
);
export const settingListSchema = lazySchema(() =>
  z.strictObject({
    items: z.array(
      settingKey.extend({
        source: settingSourceSchema.nullable(),
        state: z.enum(["following", "exception", "absent"]),
      }),
    ),
  }),
) satisfies z.ZodType<Wire.SettingList>;
export const settingPreviewRequestSchema = lazySchema(() =>
  settingKey.extend({
    operation,
    inverseOf: id.optional(),
    scope: shareScopeSchema,
    action: z.enum([
      "share",
      "onlyHere",
      "remove",
      "follow",
      "create",
      "replace",
      "retire",
    ]),
  }),
) satisfies z.ZodType<Wire.SettingPreviewRequest>;
export const settingPreviewResultSchema = lazySchema(() =>
  z.strictObject({ preview: scopePreviewSchema, previewRef: id }),
) satisfies z.ZodType<Wire.SettingPreviewResult>;
const profileReplacement = lazySchema(() =>
  settingPreviewRequestSchema.extend({
    kind: z.literal("managed_profile"),
    action: z.enum(["onlyHere", "replace"]),
  }),
);
export const scopedReplacementSchema = lazySchema(() =>
  z.strictObject({ request: profileReplacement, previewRef: id }),
) satisfies z.ZodType<Wire.ScopedReplacement>;
export const signInAuthorizationSchema = lazySchema(() =>
  z.strictObject({ attemptId: z.uuid(), authorizationId: z.uuid() }),
) satisfies z.ZodType<Wire.SignInAuthorization>;
export const settingCommitRequestSchema = lazySchema(() => {
  const commit = settingPreviewRequestSchema.extend({ previewRef: id });
  const ordinaryReplace = commit
    .omit({ inverseOf: true })
    .extend({ action: z.literal("replace") });
  const unset = { kind: z.literal("variable"), value: z.null() };
  const otherKind = id.refine((kind) => kind !== "managed_profile");
  const profile = {
    kind: z.literal("managed_profile"),
    signInAuthorization: signInAuthorizationSchema,
  };
  return z.union([
    // The server restores the previous value from the checked receipt.
    commit.extend({ action: z.literal("replace"), inverseOf: id }),
    ordinaryReplace.extend(profile),
    ordinaryReplace.extend(unset),
    commit.extend({ ...unset, action: z.enum(["create", "onlyHere"]) }),
    ordinaryReplace.extend({ kind: otherKind, value: z.string() }),
    commit.extend({ ...profile, action: z.literal("onlyHere") }),
    commit.extend({
      kind: otherKind,
      action: z.literal("onlyHere"),
      value: z.string().optional(),
    }),
    commit.extend({
      kind: otherKind,
      action: z.literal("create"),
      value: z.string(),
    }),
    commit.extend({ action: z.enum(["share", "remove", "follow", "retire"]) }),
  ]);
}) satisfies z.ZodType<Wire.SettingCommitRequest>;
export const settingStatusRequestSchema = lazySchema(() =>
  operation.pick({ operationId: true }),
) satisfies z.ZodType<Wire.SettingStatusRequest>;
export const connectorRetireSchema =
  scopeAction satisfies z.ZodType<Wire.ConnectorRetire>;
export const connectorSetupStartSchema = lazySchema(() =>
  z.strictObject({ operationId: id, environmentId }),
) satisfies z.ZodType<Wire.ConnectorSetupStart>;
export const connectorCallbackSchema =
  setupResult satisfies z.ZodType<Wire.ConnectorCallback>;
