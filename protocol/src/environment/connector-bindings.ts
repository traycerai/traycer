import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { chatAppearanceSchema } from "@traycer/protocol/host/epic/chat-appearance";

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
  "traycer",
] as const;

export const connectorProviderIdSchema = lazySchema(() =>
  z.enum(CONNECTOR_PROVIDER_IDS),
);
export type ConnectorProviderId = z.infer<typeof connectorProviderIdSchema>;

/** Opt in to per-service failures on bot settings reads. */
export const CONNECTOR_FAILED_SERVICES_CAPABILITY = "connector-failed-services";

export function failedServicesReader<T extends string>(known: readonly T[]) {
  return z
    .array(z.string())
    .transform((ids) =>
      ids.filter((id): id is T => known.some((provider) => provider === id)),
    )
    .optional();
}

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

const proposalField = lazySchema(() =>
  z
    .string()
    .regex(/^[^\r\n\u2028\u2029]+$/u)
    .trim()
    .min(1),
);

export const CONNECTOR_INSTRUCTION_MAX = 2_000;
/** What the bot does with each event, in the person's or the bot's words. */
export const connectorTriggerInstructionSchema = lazySchema(() =>
  z.string().trim().min(1).max(CONNECTOR_INSTRUCTION_MAX),
);

/** A single proposed rule. A disconnected scope can still be named by slug. */
export const triggerProposalRuleSchema = lazySchema(() =>
  z.strictObject({
    catalogueId: proposalField.max(128),
    scopeKey: proposalField.max(255).refine((key) => {
      const separator = key.indexOf(":");
      return (
        separator !== 0 &&
        (separator < 0 || key.slice(separator + 1).trim() !== "")
      );
    }, "Malformed scope key"),
    eventKind: proposalField.max(255),
    filters: z
      .record(
        identifier,
        z.union([
          z.string().max(2_048),
          z.number().finite(),
          z.boolean(),
          z.array(z.string().max(2_048)).max(64),
        ]),
      )
      .refine(
        (value) =>
          Object.keys(value).length <= 64 &&
          new TextEncoder().encode(JSON.stringify(value)).byteLength <= 65_536,
        "Too many or oversized filters",
      ),
  }),
);

export const triggerProposalInputSchema = lazySchema(() =>
  triggerProposalRuleSchema.extend({
    scopeLabel: proposalField.max(255),
    reason: proposalField.max(300),
    /** Absent for none. The server says which services take one. */
    instruction: connectorTriggerInstructionSchema.optional(),
  }),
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
                /** The server fills it; a form draws no field for it. */
                filled: z.literal(true).optional(),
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

/**
 * Sent on the usage read by a caller that reads a bot's `appearance`. The
 * answer is strict, so the server leaves the field out for any other caller:
 * an app from before it would refuse the whole answer.
 */
export const CONNECTOR_USAGE_APPEARANCE_CAPABILITY =
  "connector-usage-appearance";

/** Sent on the usage read by a caller that reads `more`, for the same reason. */
export const CONNECTOR_USAGE_MORE_CAPABILITY = "connector-usage-more";

/** Sent on the usage read by a caller that reads `unnamedBots`, likewise. */
export const CONNECTOR_USAGE_UNNAMED_CAPABILITY = "connector-usage-unnamed";

/** Only callers that opt in can read the number of triggers Disconnect ends in Jira. */
export const CONNECTOR_USAGE_JIRA_DISCONNECT_TRIGGERS_CAPABILITY =
  "connector-usage-jira-disconnect-triggers";

/** Sent on a bot's channels read by a caller that reads `mayChange`. */
export const CONNECTOR_CHANNELS_MAY_CHANGE_CAPABILITY =
  "connector-channels-may-change";

/**
 * Sent on the usage read by a caller that reads `webhooks`. Any other caller
 * would refuse an answer that holds it.
 */
export const CONNECTOR_USAGE_WEBHOOKS_CAPABILITY = "connector-usage-webhooks";

/**
 * Sent on the usage read by a caller that reads what each bot listens to:
 * `triggers`, `lastEvent`, `canEdit`, `connectedBy` and `moreBots`. The
 * answer is strict, so the server leaves them out for any other caller.
 */
export const CONNECTOR_USAGE_TRIGGERS_CAPABILITY = "connector-usage-triggers";

/**
 * Sent on the usage read and on the read of a bot's triggers by a caller that
 * reads the bot's `computer`.
 */
export const CONNECTOR_USAGE_COMPUTER_CAPABILITY = "connector-usage-computer";

/**
 * Sent on the usage read and on the read of a bot's triggers by a caller that
 * reads a trigger's `answers`.
 */
export const CONNECTOR_TRIGGER_ANSWERS_CAPABILITY = "connector-trigger-answers";

/**
 * Sent on the usage read, with the one for `triggers`, by a caller that reads a
 * bot's `paused`. Any other caller would take a paused bot for one that
 * listens, so the server leaves such a bot out for it.
 */
export const CONNECTOR_USAGE_PAUSED_CAPABILITY = "connector-usage-paused";

/**
 * Sent on the usage read and on the read of the bots in Telegram by a caller
 * that reads `activity`. Both answers are strict.
 */
export const CONNECTOR_USAGE_ACTIVITY_CAPABILITY = "connector-usage-activity";

/** Older clients reject extra fields on installation usage. */
export const CONNECTOR_USAGE_AFFECTED_BOTS_CAPABILITY =
  "connector-usage-affected-bots";

/** When a bot was last active in a service, in either direction, and since when it is there. */
export const connectorBotActivitySchema = lazySchema(() =>
  z.strictObject({
    /** Null when it never was. */
    lastAt: z.string().datetime({ offset: true }).nullable(),
    /** Null when that isn't known. */
    addedAt: z.string().datetime({ offset: true }).nullable(),
  }),
);
export type ConnectorBotActivity = z.infer<typeof connectorBotActivitySchema>;

export const connectorBotComputerSchema = lazySchema(() =>
  z.strictObject({
    name: z.string().min(1).max(1_000),
    /**
     * When it was last heard of, while the bot can't answer because its
     * computer is off. Null otherwise, and for a sandbox: an event wakes it.
     */
    offSince: z.string().datetime({ offset: true }).nullable(),
  }),
);
export type ConnectorBotComputer = z.infer<typeof connectorBotComputerSchema>;

/** The longest line a bot may write about where its answers go. */
export const CONNECTOR_TRIGGER_ANSWERS_MAX = 255;
/**
 * Where a trigger's answers go, in the bot's own words: "a note on the
 * incident, and #oncall if it's high". Null when it wrote none.
 */
export const connectorTriggerAnswersSchema = lazySchema(() =>
  z.string().min(1).max(CONNECTOR_TRIGGER_ANSWERS_MAX).nullable(),
);

/**
 * A trigger in one line, such as "All projects · Issue created · All levels".
 * The server writes it, for every place that shows the trigger.
 */
export const connectorTriggerLineSchema = lazySchema(() =>
  z.strictObject({
    bindingId: identifier,
    line: z.string().min(1).max(1_000),
  }),
);
export type ConnectorTriggerLine = z.infer<typeof connectorTriggerLineSchema>;

/**
 * Sent on the usage read by a caller that reads GitHub apart from the other
 * services, whose bots are counted sooner. An older server ignores both names
 * and answers for every service, so the caller takes only what it asked for.
 */
export const CONNECTOR_USAGE_ONLY_GITHUB_CAPABILITY =
  "connector-usage-only-github";
export const CONNECTOR_USAGE_WITHOUT_GITHUB_CAPABILITY =
  "connector-usage-without-github";

/** Readers also understand the directory of bots reachable by name alone. */
export const CONNECTOR_USAGE_GITHUB_BOTS_CAPABILITY =
  "connector-usage-github-bots";

const githubUsage = lazySchema(() =>
  z.strictObject({
    mentions: z.array(
      z.strictObject({
        name: z.string().min(1).max(500).nullable(),
        repositories: z.array(identifier).max(128),
      }),
    ),
    /** Null when the rules could not be read. A null repository means all. */
    triggers: z
      .array(
        z.strictObject({
          bindingId: identifier,
          repository: identifier.nullable(),
          events: z.array(identifier).min(1),
          paused: z.boolean(),
        }),
      )
      .max(1000)
      .nullable(),
  }),
);

const usageBot = lazySchema(() =>
  connectorBindingSchema
    .pick({ taskId: true, botOwnerKey: true, botChatId: true })
    .extend({
      title: z.string().min(1).max(1_000),
      /**
       * The mascot its owner chose; absent draws the one the chat id gives.
       * One this build cannot read counts as absent, so it never costs the
       * whole answer.
       */
      appearance: chatAppearanceSchema.optional().catch(undefined),
      triggers: z
        .array(
          connectorTriggerLineSchema.extend({
            answers: connectorTriggerAnswersSchema.optional(),
          }),
        )
        .max(1_000)
        .optional(),
      /**
       * All its triggers for this service are paused: no event reaches it until
       * one is resumed. A bot with one that runs isn't paused, and `triggers`
       * leaves out its paused ones.
       */
      paused: z.literal(true).optional(),
      github: githubUsage.optional(),
      /** Absent if unknown. */
      activity: connectorBotActivitySchema.optional(),
      /** The last event that reached the bot. Null before the first one. */
      lastEvent: z
        .strictObject({
          at: z.string().datetime({ offset: true }),
          /** The chat it went to. Absent when this reader can't open it. */
          chatId: identifier.optional(),
          /** The same id is on the message the computer stored for it. */
          deliveryId: identifier,
        })
        .nullable()
        .optional(),
      /** Whether this reader may change the bot. */
      canEdit: z.boolean().optional(),
      /**
       * The computer it runs on. Absent when that couldn't be read. One this
       * build cannot read counts as absent, like `appearance`.
       */
      computer: connectorBotComputerSchema.optional().catch(undefined),
    }),
);

const knownBots = lazySchema(() =>
  z.strictObject({
    complete: z.literal(true),
    bots: z.array(usageBot).max(1_000),
    total: z.number().int().nonnegative(),
  }),
);
const unknownBots = lazySchema(() =>
  z.strictObject({
    complete: z.literal(false),
    bots: z.tuple([]),
    total: z.null(),
  }),
);

function countsItsBots(row: {
  readonly bots: readonly unknown[];
  readonly total: number;
}): boolean {
  return row.total === row.bots.length;
}

/** GET /api/connector-bindings/usage. A missing install has no known count. */
const usageInstall = lazySchema(() => {
  const identity = {
    provider: connectorProviderIdSchema.exclude([
      "telegram",
      "webhook",
      "traycer",
    ]),
    installKey: identifier,
    // A new account can reuse the same direct install key. Managed GitHub
    // accounts and older replies do not carry an ownership generation.
    ownershipGeneration: identifier.optional(),
    /**
     * The account ID of who connected it, which the app turns into a name.
     * Null when it is no longer known.
     */
    connectedBy: identifier.nullable().optional(),
    /** There are bots here that this answer doesn't name. */
    moreBots: z.literal(true).optional(),
    /** Disconnect impact across environments. Absent when unknown. */
    affectedBots: z
      .strictObject({
        visible: z.array(
          z.strictObject({
            environmentId: identifier,
            names: z.array(z.string().min(1).max(1_000)),
          }),
        ),
        hiddenCount: z.number().int().nonnegative(),
      })
      .optional(),
  };
  return z.discriminatedUnion("complete", [
    knownBots
      .extend({
        ...identity,
        /** In addition to the configured bots. Null when the directory exceeded its budget. */
        githubNamedBots: z.array(usageBot).max(2000).nullable().optional(),
        /**
         * On the row of bots' own Teams apps: how many more bots a Disconnect
         * ends. This person can't see them, or their app isn't in Teams: it is
         * being made, waits for a Teams administrator, or was turned down.
         */
        more: z.number().int().nonnegative().optional(),
      })
      .refine(countsItsBots),
    unknownBots.extend(identity),
  ]);
});

export const connectorUsageResponseSchema = lazySchema(() =>
  z.strictObject({
    environmentId: identifier,
    installs: z.array(usageInstall),
    /**
     * How many of a service's bots no row names, though this person can see
     * them: a row names 1,000 at most. Each counts once, whatever the number of
     * its rows. Jira's leave out the bots with an app of their own, which the
     * Jira list names. A service without such bots isn't here.
     */
    unnamedBots: z
      .partialRecord(connectorProviderIdSchema, z.number().int().positive())
      .optional(),
    /** Running triggers that Disconnect ends in Jira. Absent when unknown. */
    jiraDisconnectTriggers: z.number().int().nonnegative().optional(),
    /** The bots that have a webhook here. A webhook is a bot's, with no install. */
    webhooks: z
      .discriminatedUnion("complete", [
        knownBots.refine(countsItsBots),
        unknownBots,
      ])
      .optional(),
  }),
);
export type ConnectorUsageResponse = z.infer<
  typeof connectorUsageResponseSchema
>;
