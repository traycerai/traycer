import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { defineStreamRpcContract } from "../../framework/versioned-stream-rpc";
import { z } from "zod";
import { defineRpcContract, defineUpgradePath } from "../../framework/index";
import {
  labelCatalogCommandSchema,
  groupOperationSchema,
  organizationColorSchema,
  labelDefinitionSchema,
  personalGroupsSchema,
  personalAppearanceSchema,
  personalBotOrderSchema,
  botOrderEntriesSchema,
  botOrderIdSchema,
  botOrderVersionSchema,
  taskLabelStateSchema,
  cloudListTasksRequestSchema,
  cloudListTasksRequestSchemaPre12,
  cloudListTasksRequestSchemaPre13,
  cloudListTasksRequestSchemaPre14,
  cloudListTasksResponseSchemaV10,
  cloudListTasksResponseSchemaPre13,
  cloudListTasksResponseSchemaPre14,
  cloudListTasksResponseSchema,
} from "./schemas";

const id = lazySchema(() => z.string().min(1).max(36));
const catalogAction = lazySchema(() =>
  z.discriminatedUnion("operation", [
    labelCatalogCommandSchema.options[0],
    labelCatalogCommandSchema.options[1].omit({
      expectedVersion: true,
      operationId: true,
    }),
    labelCatalogCommandSchema.options[2].omit({
      expectedVersion: true,
      operationId: true,
    }),
    labelCatalogCommandSchema.options[3],
  ]),
);
export const organizationActionSchemaV10 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("catalog"), command: catalogAction }),
    z.object({
      kind: z.literal("groups"),
      operations: z.array(groupOperationSchema).min(1).max(100),
    }),
    z.object({
      kind: z.literal("appearance"),
      taskId: id,
      color: organizationColorSchema.nullable().optional(),
      icon: z.string().max(32).nullable().optional(),
    }),
    z.object({
      kind: z.literal("labels"),
      taskId: id,
      operations: z
        .array(
          z.discriminatedUnion("operation", [
            z.object({ operation: z.literal("attach"), labelId: id }),
            z.object({
              operation: z.literal("remove"),
              ownerId: id,
              labelId: id,
            }),
          ]),
        )
        .min(1)
        .max(100),
    }),
  ]),
);
// Replaces the person's whole Bots order of one task. `expectedVersion` is the
// version the person saw, never one the host or pool attached later.
export const organizationActionSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...organizationActionSchemaV10.options,
    z.object({
      kind: z.literal("botOrder"),
      taskId: botOrderIdSchema,
      expectedVersion: botOrderVersionSchema,
      entries: botOrderEntriesSchema,
    }),
  ]),
);
export type OrganizationAction = z.infer<typeof organizationActionSchema>;
// Stable across transport retries for 30 days; do not retry an older command.
// Reusing a retained command id with different data is invalid.
export const organizationCommandSchemaV10 = lazySchema(() =>
  z.object({
    commandId: id,
    action: organizationActionSchemaV10,
  }),
);
export const organizationCommandSchema = lazySchema(() =>
  z.object({
    commandId: id,
    action: organizationActionSchema,
  }),
);
export type OrganizationCommand = z.infer<typeof organizationCommandSchema>;
export const organizationReadSchemaV10 = lazySchema(() =>
  z.object({
    taskIds: z.array(id).max(100),
  }),
);
// `botOrderTaskIds` opts the open tasks into their Bots orders, kept apart
// from `taskIds` so History's reads never carry them.
export const organizationReadSchema = lazySchema(() =>
  organizationReadSchemaV10.extend({
    botOrderTaskIds: z.array(botOrderIdSchema).max(10).optional(),
  }),
);
export const organizationViewSchemaV10 = lazySchema(() =>
  z.object({
    catalog: z.array(labelDefinitionSchema),
    groups: personalGroupsSchema,
    appearances: z.array(personalAppearanceSchema),
    taskLabels: z.record(z.string(), taskLabelStateSchema),
    ready: z.boolean(),
    authenticationRequired: z.boolean(),
    pending: z.array(
      z.object({
        commandIds: z.array(id),
        scope: z.string(),
        status: z.enum([
          "queued",
          "delivering",
          "retrying",
          "authentication-required",
        ]),
      }),
    ),
    failures: z.array(
      z.object({
        commandIds: z.array(id),
        scope: z.string(),
        reason: z.enum([
          "conflict",
          "forbidden",
          "deleted",
          "invalid",
          "dependency-failed",
        ]),
        message: z.string(),
      }),
    ),
  }),
);
// Opaque cache invalidation token, not a cloud data version. Older hosts omit it.
export const organizationViewSchemaV11 = lazySchema(() =>
  organizationViewSchemaV10.extend({
    historyInvalidation: z.string().optional(),
  }),
);
// The Bots orders of the requested `botOrderTaskIds` that the host could read.
// Absent means not served, never "no order": only a listed entry with version
// "0" says the person has none.
export const organizationViewSchema = lazySchema(() =>
  organizationViewSchemaV11.extend({
    botOrders: z.array(personalBotOrderSchema).optional(),
  }),
);
export type OrganizationView = z.infer<typeof organizationViewSchema>;
export const organizationReadV10 = defineRpcContract({
  method: "organization.read",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: organizationReadSchemaV10,
  responseSchema: organizationViewSchemaV10,
});
export const organizationRefreshV10 = defineRpcContract({
  method: "organization.refresh",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: organizationReadSchemaV10,
  responseSchema: organizationViewSchemaV10,
});
export const organizationReadV11 = defineRpcContract({
  method: "organization.read",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: organizationReadSchemaV10,
  responseSchema: organizationViewSchemaV11,
});
export const organizationReadUpgradeV10ToV11 = defineUpgradePath<
  typeof organizationReadV10,
  typeof organizationReadV11
>({
  from: organizationReadV10.schemaVersion,
  to: organizationReadV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => organizationViewSchemaV11.parse(response),
});
export const organizationRefreshV11 = defineRpcContract({
  method: "organization.refresh",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: organizationReadSchemaV10,
  responseSchema: organizationViewSchemaV11,
});
export const organizationRefreshUpgradeV10ToV11 = defineUpgradePath<
  typeof organizationRefreshV10,
  typeof organizationRefreshV11
>({
  from: organizationRefreshV10.schemaVersion,
  to: organizationRefreshV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => organizationViewSchemaV11.parse(response),
});
export const organizationReadV12 = defineRpcContract({
  method: "organization.read",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: organizationReadSchema,
  responseSchema: organizationViewSchema,
});
export const organizationReadUpgradeV11ToV12 = defineUpgradePath<
  typeof organizationReadV11,
  typeof organizationReadV12
>({
  from: organizationReadV11.schemaVersion,
  to: organizationReadV12.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => organizationViewSchema.parse(response),
});
export const organizationRefreshV12 = defineRpcContract({
  method: "organization.refresh",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: organizationReadSchema,
  responseSchema: organizationViewSchema,
});
export const organizationRefreshUpgradeV11ToV12 = defineUpgradePath<
  typeof organizationRefreshV11,
  typeof organizationRefreshV12
>({
  from: organizationRefreshV11.schemaVersion,
  to: organizationRefreshV12.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => organizationViewSchema.parse(response),
});
export const organizationCommandV10 = defineRpcContract({
  method: "organization.command",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: organizationCommandSchemaV10,
  responseSchema: lazySchema(() =>
    z.object({
      commandId: id,
      disposition: z.literal("durably-accepted"),
    }),
  ),
});
export const organizationCommandV11 = defineRpcContract({
  method: "organization.command",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: organizationCommandSchema,
  responseSchema: organizationCommandV10.responseSchema,
});
export const organizationCommandUpgradeV10ToV11 = defineUpgradePath<
  typeof organizationCommandV10,
  typeof organizationCommandV11
>({
  from: organizationCommandV10.schemaVersion,
  to: organizationCommandV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});
// Cloud filtering only sees confirmed state. Organization reads overlay local pending work.
export const organizationHistoryV10 = defineRpcContract({
  method: "organization.history",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: cloudListTasksRequestSchemaPre12,
  responseSchema: cloudListTasksResponseSchemaV10,
});
export const organizationHistoryV11 = defineRpcContract({
  method: "organization.history",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: cloudListTasksRequestSchemaPre12,
  responseSchema: cloudListTasksResponseSchemaPre13,
});
export const organizationHistoryUpgradeV10ToV11 = defineUpgradePath<
  typeof organizationHistoryV10,
  typeof organizationHistoryV11
>({
  from: organizationHistoryV10.schemaVersion,
  to: organizationHistoryV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});
// The `created-desc` sort, as `epic.listTasks@1.10` adds it.
export const organizationHistoryV12 = defineRpcContract({
  method: "organization.history",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: cloudListTasksRequestSchemaPre13,
  responseSchema: cloudListTasksResponseSchemaPre13,
});
export const organizationHistoryUpgradeV11ToV12 = defineUpgradePath<
  typeof organizationHistoryV11,
  typeof organizationHistoryV12
>({
  from: organizationHistoryV11.schemaVersion,
  to: organizationHistoryV12.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});
// Dedicated `taskKinds` filter and task `kind`/`appearance` row metadata.
export const organizationHistoryV13 = defineRpcContract({
  method: "organization.history",
  schemaVersion: { major: 1, minor: 3 } as const,
  requestSchema: cloudListTasksRequestSchemaPre14,
  responseSchema: cloudListTasksResponseSchemaPre14,
});
export const organizationHistoryUpgradeV12ToV13 = defineUpgradePath<
  typeof organizationHistoryV12,
  typeof organizationHistoryV13
>({
  from: organizationHistoryV12.schemaVersion,
  to: organizationHistoryV13.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});
// Environment filtering (`environmentIds`), explicit independent kind/label
// semantics (`taskKindsMatchSeparate`), `ownerEnvironmentId` on rows, and
// end-to-end server acknowledgement (`appliedFilterContract`).
export const organizationHistoryV14 = defineRpcContract({
  method: "organization.history",
  schemaVersion: { major: 1, minor: 4 } as const,
  requestSchema: cloudListTasksRequestSchema,
  responseSchema: cloudListTasksResponseSchema,
});
export const organizationHistoryUpgradeV13ToV14 = defineUpgradePath<
  typeof organizationHistoryV13,
  typeof organizationHistoryV14
>({
  from: organizationHistoryV13.schemaVersion,
  to: organizationHistoryV14.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});
export const organizationSubscribeV10 = defineStreamRpcContract({
  method: "organization.subscribe",
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: organizationReadSchemaV10,
  serverFrameSchema: lazySchema(() =>
    z.object({
      kind: z.literal("snapshot"),
      hasBinaryPayload: z.literal(false),
      view: organizationViewSchemaV10,
    }),
  ),
  clientFrameSchema: lazySchema(() =>
    z.object({
      kind: z.literal("refresh"),
      hasBinaryPayload: z.literal(false),
    }),
  ),
});

export const organizationSubscribeV11 = defineStreamRpcContract({
  method: "organization.subscribe",
  schemaVersion: { major: 1, minor: 1 } as const,
  openRequestSchema: organizationReadSchemaV10,
  serverFrameSchema: lazySchema(() =>
    z.object({
      kind: z.literal("snapshot"),
      hasBinaryPayload: z.literal(false),
      view: organizationViewSchemaV11,
    }),
  ),
  clientFrameSchema: organizationSubscribeV10.clientFrameSchema,
});

export const organizationSubscribeV12 = defineStreamRpcContract({
  method: "organization.subscribe",
  schemaVersion: { major: 1, minor: 2 } as const,
  openRequestSchema: organizationReadSchema,
  serverFrameSchema: lazySchema(() =>
    z.object({
      kind: z.literal("snapshot"),
      hasBinaryPayload: z.literal(false),
      view: organizationViewSchema,
    }),
  ),
  clientFrameSchema: organizationSubscribeV10.clientFrameSchema,
});
