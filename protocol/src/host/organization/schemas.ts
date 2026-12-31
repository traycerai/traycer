import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { organizationVersionSchema } from "./version-schema";
import {
  taskKindFactsSchema,
  taskKindSchema,
} from "@traycer/protocol/host/epic/task-kind";
import {
  taskFiltersSchema,
  listTasksRequestSchemaPre113,
  listTasksRequestSchemaPre110,
  listTasksResponseSchemaPre17,
  listTasksResponseSchemaPre18,
  listTaskLightSchemaPre17,
  listTaskLightSchemaPre18,
} from "@traycer/protocol/host/epic/unary-schemas";
import { z } from "zod";

export { organizationVersionSchema };
const id = lazySchema(() => z.string().min(1).max(36));
export const labelNameSchema = lazySchema(() =>
  z.string().trim().min(1).max(80),
);
export const organizationColorSchema = lazySchema(() =>
  z.string().regex(/^#[0-9a-fA-F]{6}$/),
);
export const SYSTEM_LABEL_OWNER = "__system_labels__";
export const systemLabelKeySchema = lazySchema(() =>
  z.enum(["imported", "automation"]),
);
export const labelDefinitionSchema = lazySchema(() =>
  z.object({
    ownerId: id,
    labelId: id,
    kind: z.enum(["custom", "system"]),
    systemKey: systemLabelKeySchema.nullable(),
    name: labelNameSchema,
    color: organizationColorSchema.nullable(),
    version: organizationVersionSchema,
  }),
);
export type LabelDefinition = z.infer<typeof labelDefinitionSchema>;
export const taskLabelSchema = lazySchema(() =>
  labelDefinitionSchema.extend({
    assignmentId: id,
  }),
);
export type TaskLabel = z.infer<typeof taskLabelSchema>;
export const labelCatalogCommandSchemaV10 = lazySchema(() =>
  z.discriminatedUnion("operation", [
    z.object({
      operation: z.literal("create"),
      labelId: id,
      name: labelNameSchema,
      color: organizationColorSchema,
    }),
    z.object({
      operation: z.literal("update"),
      labelId: id,
      operationId: id,
      expectedVersion: organizationVersionSchema,
      name: labelNameSchema,
      color: organizationColorSchema,
    }),
    z.object({
      operation: z.literal("delete"),
      labelId: id,
      operationId: id,
      expectedVersion: organizationVersionSchema,
    }),
    z.object({
      operation: z.literal("copy"),
      taskId: id,
      sourceOwnerId: id,
      sourceLabelId: id,
      choice: z.discriminatedUnion("kind", [
        z.object({
          kind: z.literal("create"),
          labelId: id,
          name: labelNameSchema,
        }),
        z.object({ kind: z.literal("reuse"), labelId: id }),
      ]),
    }),
  ]),
);
/**
 * `ownerId` on a create names the catalog the label joins: the caller's own
 * id, or a team the caller is a member of. Absent means the caller's own.
 * An update or a delete finds its label by id among those same catalogs.
 * There is no copy: a task shows the labels of one catalog only.
 */
export const labelCatalogCommandSchema = lazySchema(() =>
  z.discriminatedUnion("operation", [
    labelCatalogCommandSchemaV10.options[0].extend({ ownerId: id.optional() }),
    labelCatalogCommandSchemaV10.options[1],
    labelCatalogCommandSchemaV10.options[2],
  ]),
);
export type LabelCatalogCommand = z.infer<typeof labelCatalogCommandSchema>;
export const taskLabelOperationSchema = lazySchema(() =>
  z.discriminatedUnion("operation", [
    z.object({
      operation: z.literal("attach"),
      labelId: id,
      assignmentId: id,
      // null means never assigned; otherwise the exact removed lifetime observed.
      priorAssignmentId: id.nullable(),
    }),
    z.object({
      operation: z.literal("remove"),
      ownerId: id,
      labelId: id,
      assignmentId: id,
    }),
  ]),
);
/** One edit per assignment key keeps immutable batch retries safe without receipts. */
export function hasRepeatedTaskLabelAssignments(
  ownerId: string,
  operations: readonly (
    | { operation: "attach"; labelId: string }
    | { operation: "remove"; ownerId: string; labelId: string }
  )[],
): boolean {
  const keys = new Set<string>();
  return operations.some((operation) => {
    const key = JSON.stringify([
      operation.operation === "attach" ? ownerId : operation.ownerId,
      operation.labelId,
    ]);
    if (keys.has(key)) return true;
    keys.add(key);
    return false;
  });
}
export const applyTaskLabelsRequestSchema = lazySchema(() =>
  z.object({
    taskId: id,
    operations: z.array(taskLabelOperationSchema).min(1).max(100),
  }),
);
export type ApplyTaskLabelsRequest = z.infer<
  typeof applyTaskLabelsRequestSchema
>;
const position = lazySchema(() => z.number().int().min(0).max(2147483647));
export const groupOperationSchema = lazySchema(() =>
  z.discriminatedUnion("operation", [
    z.object({
      operation: z.literal("create"),
      groupId: id,
      name: labelNameSchema,
      color: organizationColorSchema,
      position,
    }),
    z.object({
      operation: z.literal("update"),
      groupId: id,
      name: labelNameSchema,
      color: organizationColorSchema,
    }),
    z.object({ operation: z.literal("delete"), groupId: id }),
    z.object({
      operation: z.literal("moveTask"),
      taskId: id,
      groupId: id,
      position,
    }),
    z.object({ operation: z.literal("removeTask"), taskId: id }),
    z.object({
      operation: z.literal("reorderGroups"),
      groupIds: z.array(id).max(1000),
    }),
    z.object({
      operation: z.literal("reorderMembers"),
      groupId: id,
      taskIds: z.array(id).max(1000),
    }),
  ]),
);
export const applyGroupOperationsRequestSchema = lazySchema(() =>
  z.object({
    operationId: id,
    expectedVersion: organizationVersionSchema,
    operations: z.array(groupOperationSchema).min(1).max(100),
  }),
);
export type ApplyGroupOperationsRequest = z.infer<
  typeof applyGroupOperationsRequestSchema
>;
export const personalGroupsSchema = lazySchema(() =>
  z.object({
    version: organizationVersionSchema,
    groups: z.array(
      z.object({
        groupId: id,
        name: labelNameSchema,
        color: organizationColorSchema,
        position,
      }),
    ),
    memberships: z.array(z.object({ taskId: id, groupId: id, position })),
  }),
);
export type PersonalGroups = z.infer<typeof personalGroupsSchema>;
export const personalAppearanceSchema = lazySchema(() =>
  z.object({
    taskId: id,
    version: organizationVersionSchema,
    color: organizationColorSchema.nullable(),
    icon: z.string().max(32).nullable(),
  }),
);
export type PersonalAppearance = z.infer<typeof personalAppearanceSchema>;
/**
 * A person's own order of one task's bots. An entry is a rank key and nothing
 * more: `me:<chatId>` for a bot in the person's own projection, `t:<chatId>`
 * for a teammate's. It carries no owner, so it never identifies a chat, grants
 * access or names an account; which chats are bots is the client's call.
 */
export const BOT_ORDER_MAX_ENTRIES = 2000;
export const BOT_ORDER_MAX_BYTES = 128 * 1024;
// `u`: up to 36 code points, not UTF-16 units; no control character and no
// lone surrogate, so every id is well-formed text a key can be built from.
export const botOrderIdSchema = lazySchema(() =>
  z.string().regex(/^[^\p{Cc}\p{Cs}]{1,36}$/u),
);
const botOrderEntrySchema = lazySchema(() =>
  z.string().regex(/^(me|t):[^\p{Cc}\p{Cs}]{1,36}$/u),
);
// The grammar gates the range check: `organizationVersionSchema` alone runs
// its `BigInt` refinement on a failed match and throws.
export const botOrderVersionSchema = lazySchema(() =>
  z
    .string()
    .regex(/^(0|[1-9][0-9]{0,18})$/)
    .pipe(organizationVersionSchema),
);
export const botOrderEntriesSchema = lazySchema(() =>
  z
    .array(botOrderEntrySchema)
    .max(BOT_ORDER_MAX_ENTRIES)
    .refine(
      (entries) => new Set(entries).size === entries.length,
      "Repeated bot order entry",
    )
    .refine(
      (entries) =>
        new TextEncoder().encode(JSON.stringify(entries)).byteLength <=
        BOT_ORDER_MAX_BYTES,
      "Bot order is too large",
    ),
);
export const personalBotOrderSchema = lazySchema(() =>
  z.object({
    taskId: botOrderIdSchema,
    version: botOrderVersionSchema,
    entries: botOrderEntriesSchema,
  }),
);
export type PersonalBotOrder = z.infer<typeof personalBotOrderSchema>;
export const readBotOrdersRequestSchema = lazySchema(() =>
  z.object({ taskIds: z.array(botOrderIdSchema).min(1).max(10) }),
);
export const patchBotOrderRequestSchema = lazySchema(() =>
  z.object({
    taskId: botOrderIdSchema,
    operationId: botOrderIdSchema,
    expectedVersion: botOrderVersionSchema,
    entries: botOrderEntriesSchema,
  }),
);
export type PatchBotOrderRequest = z.infer<typeof patchBotOrderRequestSchema>;
export const patchPersonalAppearanceRequestSchema = lazySchema(() =>
  z
    .object({
      taskId: id,
      operationId: id,
      expectedVersion: organizationVersionSchema,
      color: organizationColorSchema.nullable().optional(),
      icon: z.string().max(32).nullable().optional(),
    })
    .refine(
      (value) => value.color !== undefined || value.icon !== undefined,
      "Empty appearance patch",
    ),
);
export type PatchPersonalAppearanceRequest = z.infer<
  typeof patchPersonalAppearanceRequestSchema
>;
export const readOrganizationTasksRequestSchema = lazySchema(() =>
  z.object({
    taskIds: z.array(id).max(100),
  }),
);
// Permission revocation may advance the source version while forcing false.
// A stale response supplies that floor: persist a higher counter and recompute
// the current shell state before publishing again. No offline expiration.
export const publishAutomationRequestSchema = lazySchema(() =>
  z.object({
    taskId: id,
    version: organizationVersionSchema,
    hasAutomation: z.boolean(),
  }),
);
export type PublishAutomationRequest = z.infer<
  typeof publishAutomationRequestSchema
>;
export const publishAutomationResponseSchema = lazySchema(() =>
  z.object({
    version: organizationVersionSchema,
    disposition: z.enum(["applied", "acknowledged", "stale"]),
  }),
);
export type PublishAutomationResponse = z.infer<
  typeof publishAutomationResponseSchema
>;
// Versioned writes return the accepted head. Receipts live only at that head.
export const organizationMutationResultSchema = lazySchema(() =>
  z.object({
    disposition: z.enum(["applied", "acknowledged", "conflict"]),
    version: organizationVersionSchema.optional(),
  }),
);
export type OrganizationMutationResult = z.infer<
  typeof organizationMutationResultSchema
>;

// Active labels plus the removed lifetimes of the task's catalog, for safe
// reattachment.
export const taskLabelStateSchemaV10 = lazySchema(() =>
  z.object({
    labels: z.array(taskLabelSchema),
    removed: z.array(z.object({ ownerId: id, labelId: id, assignmentId: id })),
  }),
);
/**
 * `catalogOwnerId` is the owner of the one catalog whose labels this task
 * takes: the team of a team environment's task, otherwise a person. An
 * attach names a label of that catalog and no other. Older servers omit it;
 * the catalog is then the caller's own.
 */
export const taskLabelStateSchema = lazySchema(() =>
  taskLabelStateSchemaV10.extend({ catalogOwnerId: id.optional() }),
);
export type TaskLabelState = z.infer<typeof taskLabelStateSchema>;

// `organization.history@1.0`–`@1.2` filters, frozen before `taskKinds` (`@1.3`).
export const cloudTaskFiltersSchemaPre13 = lazySchema(() =>
  taskFiltersSchema.extend({
    labelNames: z.array(labelNameSchema).max(50).optional(),
    labelMatchMode: z.enum(["any", "all"]).optional(),
    groupIds: z.array(id).max(100).optional(),
    includeUngrouped: z.boolean().optional(),
  }),
);
// `organization.history@1.3` filters, frozen before `environmentIds` and
// `taskKindsMatchSeparate` (`@1.4`).
export const cloudTaskFiltersSchemaPre14 = lazySchema(() =>
  cloudTaskFiltersSchemaPre13.extend({
    taskKinds: z.array(taskKindSchema).max(10).optional(),
  }),
);
export const cloudTaskFiltersSchema = lazySchema(() =>
  cloudTaskFiltersSchemaPre14.extend({
    environmentIds: z
      .array(z.string().trim().min(1).max(64))
      .max(50)
      .optional(),
    taskKindsMatchSeparate: z.literal(true).optional(),
  }),
);
export type CloudTaskFilters = z.infer<typeof cloudTaskFiltersSchema>;
// `organization.history@1.0`/`@1.1` requests, frozen before the
// `created-desc` sort (`@1.2`, with `epic.listTasks@1.10`).
export const cloudListTasksRequestSchemaPre12 = lazySchema(() =>
  listTasksRequestSchemaPre110.extend({
    filters: cloudTaskFiltersSchemaPre13.nullable(),
  }),
);
// `organization.history@1.2` requests, frozen before `taskKinds` (`@1.3`).
export const cloudListTasksRequestSchemaPre13 = lazySchema(() =>
  listTasksRequestSchemaPre113.extend({
    filters: cloudTaskFiltersSchemaPre13.nullable(),
  }),
);
// `organization.history@1.3` requests, frozen before `environmentIds` and
// `taskKindsMatchSeparate` (`@1.4`).
export const cloudListTasksRequestSchemaPre14 = lazySchema(() =>
  listTasksRequestSchemaPre113.extend({
    filters: cloudTaskFiltersSchemaPre14.nullable(),
  }),
);
export const cloudListTasksRequestSchema = lazySchema(() =>
  listTasksRequestSchemaPre113.extend({
    filters: cloudTaskFiltersSchema.nullable(),
  }),
);
export type CloudListTasksRequest = z.infer<typeof cloudListTasksRequestSchema>;
export const taskOrganizationSchema = lazySchema(() =>
  z.object({
    labels: z.array(taskLabelSchema),
    appearance: personalAppearanceSchema,
    group: z
      .object({
        groupId: id,
        name: labelNameSchema,
        color: organizationColorSchema,
      })
      .nullable(),
  }),
);
export type TaskOrganization = z.infer<typeof taskOrganizationSchema>;
// `organization.history@1.0` shipped before the per-viewer activity key.
// Freeze its row and page instead of inheriting the live epic list schemas.
export const cloudListTaskLightSchemaV10 = lazySchema(() =>
  listTaskLightSchemaPre17.extend({
    organization: taskOrganizationSchema.optional(),
  }),
);
export const cloudListTasksResponseSchemaV10 = lazySchema(() =>
  listTasksResponseSchemaPre17.extend({
    tasks: z.array(cloudListTaskLightSchemaV10),
    organizationFacets: z
      .object({ labelNames: z.array(labelNameSchema) })
      .optional(),
  }),
);

// `organization.history@1.1`/`@1.2` rows, pinned to the `epic.listTasks@1.7`
// row and frozen before `kind` and `appearance` (`@1.3`): a released response
// must not follow the moving `listTaskLightSchema`.
export const cloudListTaskLightSchemaPre13 = lazySchema(() =>
  listTaskLightSchemaPre18.extend({
    organization: taskOrganizationSchema.optional(),
  }),
);
export const cloudListTasksResponseSchemaPre13 = lazySchema(() =>
  listTasksResponseSchemaPre18.extend({
    tasks: z.array(cloudListTaskLightSchemaPre13),
    organizationFacets: z
      .object({ labelNames: z.array(labelNameSchema) })
      .optional(),
  }),
);

// `organization.history@1.3`: carries optional `kind` and `appearance` so
// filtered history rows retain their Factory badge. Frozen before
// `ownerEnvironmentId` and `appliedFilterContract` (`@1.4`).
export const cloudListTaskLightSchemaPre14 = lazySchema(() =>
  cloudListTaskLightSchemaPre13.extend(taskKindFactsSchema.partial().shape),
);
export const cloudListTasksResponseSchemaPre14 = lazySchema(() =>
  listTasksResponseSchemaPre18.extend({
    tasks: z.array(cloudListTaskLightSchemaPre14),
    organizationFacets: z
      .object({ labelNames: z.array(labelNameSchema) })
      .optional(),
  }),
);

// `organization.history@1.4`: carries optional `ownerEnvironmentId` on rows
// and `appliedFilterContract` on the page so clients can verify end-to-end
// cloud enforcement of `@1.4` environment and independent kind/label filters.
export const cloudListTaskLightSchema = lazySchema(() =>
  cloudListTaskLightSchemaPre14.extend({
    ownerEnvironmentId: z.string().optional(),
  }),
);
export const cloudListTasksResponseSchema = lazySchema(() =>
  listTasksResponseSchemaPre18.extend({
    tasks: z.array(cloudListTaskLightSchema),
    organizationFacets: z
      .object({ labelNames: z.array(labelNameSchema) })
      .optional(),
    appliedFilterContract: z.literal("v1.4").optional(),
  }),
);
export type CloudListTasksResponse = z.infer<
  typeof cloudListTasksResponseSchema
>;
