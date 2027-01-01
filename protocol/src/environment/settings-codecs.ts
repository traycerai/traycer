import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  bindingSchema,
  capabilitiesSchema,
  counterSchema,
  environmentKeySchema as environmentId,
  environmentVersionSchema as target,
  referenceSchema as id,
  revisionSchema as revision,
  targetedOperationSchema as operation,
} from "./multi-environment";
import { monthlyTotalsSchema } from "./operation-codecs";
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
export const workStatusSchema = lazySchema(() =>
  z.discriminatedUnion("state", [
    work.extend({
      state: z.enum(["pending", "denied", "cancelled", "lost", "finished"]),
    }),
    work.extend({ state: z.literal("active"), workerIncarnation: id }),
  ]),
) satisfies z.ZodType<Wire.WorkStatus>;
