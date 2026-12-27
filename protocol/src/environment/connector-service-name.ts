import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { connectorBotKeySchema } from "./connector-bot-settings";

const installKey = lazySchema(() => z.string().min(1).max(255));
const version = lazySchema(() => z.string().min(1).max(512));
const name = lazySchema(() => z.string().min(1).max(1_000));

/** One connected bot in one service. A missing route keeps the older controls. */
export const connectorServiceNameQuerySchema = lazySchema(() =>
  connectorBotKeySchema.extend({
    provider: z.enum([
      "github",
      "discord",
      "slack",
      "telegram",
      "jira",
      "teams",
      "linear",
      "gitlab",
    ]),
    installKey,
  }),
);
export type ConnectorServiceNameQuery = z.infer<
  typeof connectorServiceNameQuerySchema
>;

/** Null follows the current title. Typed text is conditional on the title at read time. */
export const connectorServiceNameUpdateSchema = lazySchema(() =>
  z.union([
    connectorServiceNameQuerySchema.extend({ version, name: name.nullable() }),
    connectorBotKeySchema.extend({
      provider: z.literal("github"),
      name: name.nullable(),
      targets: z
        .array(z.strictObject({ installKey, version }))
        .min(1)
        .max(2_000)
        .refine(
          (targets) =>
            new Set(targets.map((target) => target.installKey)).size ===
            targets.length,
        ),
    }),
  ]),
);

export const connectorServiceNameResponseReaderSchema = lazySchema(() =>
  z.object({
    name,
    followsDisplayName: z.boolean(),
    version,
    workspaceLabel: z.string(),
    maxLength: z.number().int().positive(),
    username: z.string().min(1).nullable(),
    refusal: z.literal("INVALID").optional(),
  }),
);
export type ConnectorServiceName = z.infer<
  typeof connectorServiceNameResponseReaderSchema
>;

export const connectorServiceNameRefusalSchema = lazySchema(() =>
  z.object({
    code: z.enum([
      "SERVICE_NAME_CONFLICT",
      "SERVICE_NAME_STALE",
      "SERVICE_NAME_INVALID",
      "SERVICE_NAME_DISCONNECTED",
      "SERVICE_NAME_RATE_LIMITED",
      "SERVICE_NAME_FAILED",
    ]),
    details: z
      .object({
        targetIndex: z.number().int().nonnegative().optional(),
        retryAfterSeconds: z.number().int().positive().optional(),
        partial: z.literal(true).optional(),
      })
      .optional()
      .catch(undefined),
  }),
);
