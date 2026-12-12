import { z } from "zod";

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

export const connectorProviderIdSchema = z.enum(CONNECTOR_PROVIDER_IDS);
export type ConnectorProviderId = z.infer<typeof connectorProviderIdSchema>;

const identifier = z.string().min(1).max(255);
const triggerScalar = z.union([
  z.string().max(2_048),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);
const triggerParameters = z
  .record(identifier, z.union([triggerScalar, z.array(triggerScalar).max(64)]))
  .refine(
    (value) => Object.keys(value).length <= 64,
    "too many trigger parameters",
  )
  .refine(
    (value) =>
      new TextEncoder().encode(JSON.stringify(value)).byteLength <= 65_536,
    "trigger parameters exceed 64 KiB",
  );

export const connectorBindingSchema = z.strictObject({
  id: identifier,
  environmentId: identifier,
  provider: connectorProviderIdSchema,
  installKey: identifier,
  taskId: identifier,
  botChatId: identifier,
  botOwnerKey: identifier,
  scopeKey: identifier,
  triggers: z
    .array(z.strictObject({ kind: identifier, parameters: triggerParameters }))
    .max(64),
  createdByUserId: identifier,
  createdAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true }),
});
export type ConnectorBinding = z.infer<typeof connectorBindingSchema>;

export const connectorBindingDefinitionSchema = z.strictObject({
  triggers: z
    .array(
      z.strictObject({
        kind: identifier,
        label: z.string().max(255),
        sender: z.enum(["human", "system", "either"]),
        requiresExistingConversation: z.boolean(),
        addressesBot: z.boolean(),
        parameters: z
          .array(
            z.strictObject({
              key: identifier,
              type: z.enum(["string", "number", "boolean", "string-list"]),
              required: z.boolean(),
            }),
          )
          .max(64),
      }),
    )
    .max(64),
  scopeKinds: z.array(identifier).max(64),
});
export type ConnectorBindingSchema = z.infer<
  typeof connectorBindingDefinitionSchema
>;
