import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

export const CONNECTOR_PROVIDER_IDS = [
  "slack",
  "github",
  "linear",
  "sentry",
  "pagerduty",
  "discord",
  "telegram",
  "teams",
  "gitlab",
  "jira",
  "webhook",
] as const;

export const connectorProviderIdSchema = lazySchema(() =>
  z.enum(CONNECTOR_PROVIDER_IDS),
);
export type ConnectorProviderId = z.infer<typeof connectorProviderIdSchema>;

const identifier = lazySchema(() => z.string().min(1).max(255));
const triggerScalar = lazySchema(() =>
  z.union([z.string().max(2_048), z.number().finite(), z.boolean(), z.null()]),
);
const triggerParameters = lazySchema(() =>
  z
    .record(
      identifier,
      z.union([triggerScalar, z.array(triggerScalar).max(64)]),
    )
    .refine(
      (value) => Object.keys(value).length <= 64,
      "too many trigger parameters",
    )
    .refine(
      (value) =>
        new TextEncoder().encode(JSON.stringify(value)).byteLength <= 65_536,
      "trigger parameters exceed 64 KiB",
    ),
);

export const connectorBindingSchema = lazySchema(() =>
  z.strictObject({
    id: identifier,
    environmentId: identifier,
    provider: connectorProviderIdSchema,
    installKey: identifier,
    taskId: identifier,
    botChatId: identifier,
    botOwnerKey: identifier,
    scopeKey: identifier,
    triggers: z
      .array(
        z.strictObject({ kind: identifier, parameters: triggerParameters }),
      )
      .max(64),
    createdByUserId: identifier,
    createdAt: z.string().datetime({ offset: true }),
    updatedAt: z.string().datetime({ offset: true }),
  }),
);
export type ConnectorBinding = z.infer<typeof connectorBindingSchema>;

/** Who may send an event a trigger matches. */
export const CONNECTOR_TRIGGER_SENDERS = ["human", "system", "either"] as const;
/** The value types a trigger parameter takes. */
export const CONNECTOR_TRIGGER_PARAMETER_TYPES = [
  "string",
  "number",
  "boolean",
  "string-list",
] as const;

/** The default for addressed comments is independent of ordinary trigger scopes. */
export const connectorMentionScopeSchema = lazySchema(() =>
  z.strictObject({
    key: z.literal("all"),
    label: z.string().min(1).max(255),
    narrowKind: z.enum(["repo", "project", "team"]),
  }),
);

export const connectorBindingDefinitionSchema = lazySchema(() =>
  z.strictObject({
    triggers: z
      .array(
        z.strictObject({
          kind: identifier,
          label: z.string().max(255),
          sender: z.enum(CONNECTOR_TRIGGER_SENDERS),
          requiresExistingConversation: z.boolean(),
          addressesBot: z.boolean(),
          parameters: z
            .array(
              z.strictObject({
                key: identifier,
                type: z.enum(CONNECTOR_TRIGGER_PARAMETER_TYPES),
                required: z.boolean(),
              }),
            )
            .max(64),
        }),
      )
      .max(64),
    scopeKinds: z.array(identifier).max(64),
    mentionScope: connectorMentionScopeSchema.optional(),
  }),
);
export type ConnectorBindingSchema = z.infer<
  typeof connectorBindingDefinitionSchema
>;
