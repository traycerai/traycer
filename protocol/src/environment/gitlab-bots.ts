import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { connectorBotKeySchema } from "./connector-bot-settings";
import { GITLAB_PROJECT_LIMIT } from "./gitlab-projects";

/**
 * `/api/connector-bindings/gitlab`: one bot on GitLab, under names of its own.
 * A server from before it answers 404, which says nothing about the bot.
 */

/** The most connected projects a read names, for the project pickers. */
export const GITLAB_BOT_CONNECTED_LIMIT = 200;

/** The 409 of a rename to a name somebody on GitLab has. */
export const GITLAB_NAME_TAKEN = "GITLAB_NAME_TAKEN";
/** The 422 of a rename to a name GitLab takes from nobody. */
export const GITLAB_NAME_INVALID = "GITLAB_NAME_INVALID";
/** The 503 of a call that GitLab didn't answer. */
export const GITLAB_UNAVAILABLE = "GITLAB_UNAVAILABLE";

const projectId = lazySchema(() => z.string().regex(/^[1-9][0-9]{0,19}$/));
const label = lazySchema(() => z.string().min(1).max(1024));
const username = lazySchema(() => z.string().min(1).max(255));
const gitlabUrl = lazySchema(() =>
  z.url({ protocol: /^https$/, hostname: /^gitlab\.com$/ }).max(2_048),
);

/**
 * Why a bot isn't in a project or group: GitLab didn't answer, the group has as
 * many accounts as it may, the person who connected has too low a role, or
 * GitLab said no without one of these.
 */
export const gitlabBotReasonSchema = lazySchema(() =>
  z.enum(["down", "limit", "role", "refused"]),
);
export type GitlabBotReason = z.infer<typeof gitlabBotReasonSchema>;

/** "all", or the projects a bot hears mentions in. */
export const gitlabBotScopesSchema = lazySchema(() =>
  z.union([
    z.literal("all"),
    z.array(projectId).min(1).max(GITLAB_PROJECT_LIMIT),
  ]),
);
export type GitlabBotScopes = z.infer<typeof gitlabBotScopesSchema>;

export const gitlabBotQuerySchema = connectorBotKeySchema;
/** Adds the bot, and tries again what failed. Safe to repeat. */
export const gitlabBotAddSchema = lazySchema(() =>
  connectorBotKeySchema.extend({ installKey: z.uuid() }),
);
export type GitlabBotAdd = z.infer<typeof gitlabBotAddSchema>;
/** `base` is the part before the ending, as typed: the server judges it. */
export const gitlabBotRenameSchema = lazySchema(() =>
  connectorBotKeySchema.extend({
    base: z.string().min(1).max(255),
    version: z.uuid(),
  }),
);
export type GitlabBotRename = z.infer<typeof gitlabBotRenameSchema>;
export const gitlabBotMentionsSchema = lazySchema(() =>
  connectorBotKeySchema.extend({ scopes: gitlabBotScopesSchema }),
);
export type GitlabBotMentions = z.infer<typeof gitlabBotMentionsSchema>;

function responseSchema(reader: boolean) {
  function object<T extends z.ZodRawShape>(shape: T) {
    return reader ? z.object(shape) : z.strictObject(shape);
  }
  // A later server's reason must not cost the app the whole answer.
  const reason = reader
    ? gitlabBotReasonSchema.catch("refused")
    : gitlabBotReasonSchema;
  const connection = object({
    installKey: z.uuid(),
    /** `ended`: GitLab ended the access. Bots answer on; adding needs Reconnect. */
    state: z.enum(["connected", "setting-up", "ended"]),
    /** The GitLab username that connected it. */
    account: z.string().min(1),
    projects: object({
      all: z.boolean(),
      count: z.number().int().nonnegative(),
      connected: z
        .array(object({ id: projectId, label }))
        .max(reader ? Infinity : GITLAB_BOT_CONNECTED_LIMIT),
    }),
  });
  const bot = object({
    state: z.enum(["adding", "on", "failed", "waiting-for-projects"]),
    /** With `ending` the first of `names`, as the rename splits it. */
    base: z.string(),
    ending: z.string(),
    /** Null before the bot has an account, and there is nothing to rename. */
    version: z.uuid().nullable(),
    /** At most one for each root group or project. The row shows the first. */
    names: z.array(
      object({
        username,
        scope: z.enum(["group", "project"]),
        scopeId: projectId,
        scopeLabel: label,
        url: gitlabUrl,
      }),
    ),
    mentions: z.union([
      z.literal("all"),
      z.array(object({ projectId, label, connected: z.boolean() })),
    ]),
    /** Projects the bot should hear and isn't in. */
    missing: z.array(object({ projectId, label, reason })),
    /** Only when no name works. */
    failure: object({
      reason,
      groupLabel: label.nullable(),
      url: gitlabUrl.nullable(),
    }).nullable(),
  });
  return object({ connection: connection.nullable(), bot: bot.nullable() });
}

/** What every call answers. `bot` is null when it isn't on GitLab. */
export const gitlabBotResponseSchema = lazySchema(() => responseSchema(false));
export const gitlabBotResponseReaderSchema = lazySchema(() =>
  responseSchema(true),
);
export type GitlabBotResponse = z.infer<typeof gitlabBotResponseSchema>;

/** The body of a {@link GITLAB_NAME_TAKEN}: `username` is the full name tried. */
export const gitlabNameTakenSchema = lazySchema(() =>
  z.object({
    code: z.literal(GITLAB_NAME_TAKEN),
    details: z.object({ username }),
  }),
);
