import { failedServicesReader } from "./connector-bindings";
import { z } from "zod";
import { normalizeConnectorMentionName } from "./connector-mention-text";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

export const connectorMentionProviderSchema = lazySchema(() =>
  z.enum(["github", "gitlab", "jira", "linear"]),
);
export const connectorChatMentionProviderSchema = lazySchema(() =>
  z.enum(["discord", "teams"]),
);
/** Every provider where a bot answers to its mention name. */
export const connectorNamedProviderSchema = lazySchema(() =>
  z.enum([
    ...connectorMentionProviderSchema.options,
    ...connectorChatMentionProviderSchema.options,
  ]),
);
export type ConnectorNamedProvider = z.infer<
  typeof connectorNamedProviderSchema
>;
const identifier = lazySchema(() => z.string().min(1).max(255));
const narrow = lazySchema(() =>
  z.strictObject({
    installKey: identifier,
    scopeKeys: z.array(identifier).min(1).max(128),
  }),
);

// One name per covered project at the GitLab install binding read limit.
export const CONNECTOR_MENTION_NAMES_LIMIT = 2_000;
export const connectorMentionNameSchema = lazySchema(() =>
  z.string().min(1).max(1024),
);

const workspaceKey = lazySchema(() => z.string().regex(/^[0-9a-f]{64}$/iu));
const workspaceLabel = lazySchema(() =>
  z.string().refine((label) => label.trim().length > 0),
);
const projectScope = lazySchema(() =>
  identifier.regex(/^project:[1-9][0-9]*$/u),
);

// In Unicode mode the surrogate range matches only unpaired code units.
// Reject line breaks before a draft is trimmed, including at either edge.
function isSingleLineMentionName(name: string): boolean {
  return !/[\r\n\u2028\u2029\ud800-\udfff]/u.test(name);
}

function isAssignedMentionName(name: string): boolean {
  return (
    isSingleLineMentionName(name) &&
    name.length > 0 &&
    name.length <= 500 &&
    name === normalizeConnectorMentionName(name)
  );
}

const singleLine = lazySchema(() => z.string().refine(isSingleLineMentionName));

/** An assignment is evidence. Never repair it while reading or comparing it. */
export const connectorAssignedMentionNameSchema = lazySchema(() =>
  singleLine.refine(
    (name) =>
      name.length > 0 &&
      name.length <= 500 &&
      name === normalizeConnectorMentionName(name),
  ),
);

const editableName = lazySchema(() =>
  singleLine
    .transform(normalizeConnectorMentionName)
    .pipe(connectorAssignedMentionNameSchema),
);

const nameTarget = {
  taskId: identifier,
  botOwnerKey: identifier,
  botChatId: identifier,
  provider: connectorNamedProviderSchema,
  installKey: identifier,
};

export const connectorMentionNameQuerySchema = lazySchema(() =>
  z
    .strictObject({ ...nameTarget, scopeKey: projectScope.optional() })
    .refine(
      (target) =>
        (target.provider === "gitlab") === (target.scopeKey !== undefined),
    )
    .transform((target) => ({ ...target, scopeKey: target.scopeKey ?? null })),
);
export type ConnectorMentionNameQuery = z.infer<
  typeof connectorMentionNameQuerySchema
>;

export const connectorMentionNameUpdateSchema = lazySchema(() =>
  z
    .strictObject({
      ...nameTarget,
      scopeKey: projectScope.nullish(),
      mentionName: editableName,
      version: z.uuid(),
    })
    .refine(
      (target) => (target.provider === "gitlab") === (target.scopeKey != null),
    )
    .transform((target) => ({ ...target, scopeKey: target.scopeKey ?? null })),
);
export type ConnectorMentionNameUpdate = z.infer<
  typeof connectorMentionNameUpdateSchema
>;

export const connectorMentionNameResponseSchema = lazySchema(() =>
  z.strictObject({
    mentionName: connectorAssignedMentionNameSchema,
    version: z.uuid(),
    workspaceLabel,
    workspaceKey,
    followsDisplayName: z.boolean(),
  }),
);
export type ConnectorMentionNameResponse = z.infer<
  typeof connectorMentionNameResponseSchema
>;

export const connectorMentionNameCheckResponseSchema = lazySchema(() =>
  z.strictObject({ available: z.literal(true) }),
);
export type ConnectorMentionNameCheckResponse = z.infer<
  typeof connectorMentionNameCheckResponseSchema
>;

/** A conflict uses the workspace label already read by the editor. */
export const CONNECTOR_MENTION_CONFLICT = "CONNECTOR_MENTION_CONFLICT";
export const CONNECTOR_MENTION_STALE = "CONNECTOR_MENTION_STALE";

export const connectorMentionCopyNameSchema = lazySchema(() =>
  z
    .strictObject({
      installKey: identifier,
      scopeKey: identifier.nullable(),
      mentionName: connectorMentionNameSchema,
      workspaceKey: workspaceKey.optional(),
      workspaceLabel: workspaceLabel.optional(),
      followsDisplayName: z.boolean().optional(),
    })
    .refine((name) => {
      const grouped = name.workspaceKey !== undefined;
      return (
        (name.workspaceLabel !== undefined) === grouped &&
        (name.followsDisplayName !== undefined) === grouped &&
        (!grouped || isAssignedMentionName(name.mentionName))
      );
    }),
);

/** A narrowed provider can have no scopes on any current installation.
 * Only the editor can choose where to enable it again. */
export const connectorMentionChoiceSchema = lazySchema(() =>
  z.strictObject({
    provider: connectorMentionProviderSchema,
    state: z.enum(["everywhere", "narrowed", "removed"]),
    names: z
      .array(connectorMentionCopyNameSchema)
      .max(CONNECTOR_MENTION_NAMES_LIMIT)
      .optional(),
    scopes: z
      .array(z.strictObject({ installKey: identifier, scopeKey: identifier }))
      .max(128),
  }),
);
export type ConnectorMentionChoice = z.infer<
  typeof connectorMentionChoiceSchema
>;

/** A bot answers in every channel of a chat install, or in none. */
export const connectorChatMentionSchema = lazySchema(() =>
  z.object({
    provider: connectorChatMentionProviderSchema,
    installKey: identifier,
    state: z.enum(["everywhere", "removed"]),
    names: z.array(connectorMentionCopyNameSchema),
  }),
);
export type ConnectorChatMention = z.infer<typeof connectorChatMentionSchema>;

/** [] removes, ["all"] restores, otherwise replace the selected scopes.
 * GitLab can name projects beside "all" to connect them; projects the bot
 * already connected stay. Only GitHub has multiple live installations.
 * A chat provider takes only [] or ["all"]. */
export const connectorMentionUpdateSchema = lazySchema(() =>
  z
    .strictObject({
      taskId: identifier,
      botOwnerKey: identifier,
      botChatId: identifier,
      provider: connectorNamedProviderSchema,
      installKey: identifier,
      scopeKeys: z.array(identifier).max(128),
      otherInstalls: z.array(narrow).min(1).max(99).optional(),
    })
    .refine((update) => {
      if (
        update.otherInstalls &&
        (update.provider !== "github" || !update.scopeKeys.length)
      )
        return false;
      if (
        connectorChatMentionProviderSchema.safeParse(update.provider).success &&
        update.scopeKeys.some((key) => key !== "all")
      )
        return false;
      const selections = [update, ...(update.otherInstalls ?? [])];
      const keys = selections.flatMap((s) => s.scopeKeys);
      return (
        new Set(selections.map((s) => s.installKey)).size ===
          selections.length &&
        keys.length <= 128 &&
        new Set(keys).size === keys.length &&
        (!keys.includes("all") ||
          keys.length === 1 ||
          update.provider === "gitlab")
      );
    }),
);
export type ConnectorMentionUpdate = z.infer<
  typeof connectorMentionUpdateSchema
>;

/** A GitLab project the bot's own mention choice keeps connected.
 * `replies` is `plan` when the project's GitLab plan refuses a reply token. */
export const connectorMentionProjectSchema = lazySchema(() =>
  z.object({
    installKey: identifier,
    scopeKey: projectScope,
    replies: z.enum(["ready", "unavailable", "plan"]),
  }),
);
export type ConnectorMentionProject = z.infer<
  typeof connectorMentionProjectSchema
>;

/** A project connected to the environment's GitLab, whichever bot uses it. */
export const connectorGitlabConnectedSchema = lazySchema(() =>
  z.object({
    installKey: identifier,
    scopeKey: projectScope,
    label: z.string().optional(),
    state: z.enum(["ready", "unavailable", "plan", "setting-up"]),
  }),
);
export type ConnectorGitlabConnected = z.infer<
  typeof connectorGitlabConnectedSchema
>;

const gitlabConnectedEntry = lazySchema(() =>
  z.union([
    connectorGitlabConnectedSchema,
    z
      .object({ state: z.string() })
      .refine(
        ({ state }) =>
          !connectorGitlabConnectedSchema.shape.state.safeParse(state).success,
      )
      .transform(() => null),
  ]),
);

const chatMentionEntry = lazySchema(() =>
  z.union([
    connectorChatMentionSchema,
    z
      .object({ provider: z.string() })
      .refine(
        ({ provider }) =>
          !connectorChatMentionProviderSchema.safeParse(provider).success,
      )
      .transform(() => null),
  ]),
);

/** The name a place had when it was chosen, for one its provider no longer
 * lists. */
const scopeName = lazySchema(() =>
  z.object({
    installKey: identifier,
    scopeKey: identifier,
    name: z.string().trim().min(1).max(255),
  }),
);

/** The other lists sit beside the choices because released apps reject an
 * unknown field or provider on a choice. The absence of one means the server
 * cannot do it. An entry of a chat provider or a GitLab state this reader does
 * not know is dropped. */
export const connectorMentionsResponseSchema = lazySchema(() =>
  z
    .object({
      failed: failedServicesReader(connectorNamedProviderSchema.options),
      mentions: z.array(connectorMentionChoiceSchema).max(4),
      scopeNames: z.array(scopeName).optional(),
      /** The bot was taken off GitHub. Said whether or not an account works:
       * with none working, GitHub has no choice here to say it. */
      removed: z.boolean().optional(),
      /** False when the asking person's writes are refused. Absent when not. */
      canEdit: z.boolean().optional(),
      gitlabProjects: z
        .array(connectorMentionProjectSchema)
        .max(128)
        .optional(),
      chatMentions: z
        .array(chatMentionEntry)
        .transform((entries) => entries.filter((entry) => entry !== null))
        .optional(),
      gitlabConnected: z
        .array(gitlabConnectedEntry)
        .transform((entries) => entries.filter((entry) => entry !== null))
        .optional(),
      /** The services whose choice has no names because the bot's is still being
       * registered there. */
      waitingNames: z.array(z.string()).optional(),
    })
    .refine(
      ({ mentions, chatMentions, failed, removed, waitingNames }) =>
        [...mentions, ...(chatMentions ?? [])].every(
          ({ provider }) => !failed?.includes(provider),
        ) &&
        !(removed !== undefined && failed?.includes("github")) &&
        !failed?.some((id) => waitingNames?.includes(id)),
    ),
);
export type ConnectorMentionsResponse = z.infer<
  typeof connectorMentionsResponseSchema
>;
