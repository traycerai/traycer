import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { connectorBotKeySchema } from "@traycer/protocol/environment/connector-bot-settings";
import { chatAppearanceSchema } from "@traycer/protocol/host/epic/chat-appearance";

/**
 * A bot in Jira under its own name. Served beside the channels list, never
 * inside it, as a bot's own Slack app is: an app that does not know these
 * routes keeps reading the list it knows. A server without them answers 404,
 * which reads as `unavailable`.
 */

/** Why a bot is not in Jira; its row says it in one line. */
export const jiraAppRefusalSchema = lazySchema(() =>
  z.enum([
    /** Atlassian holds as many of Traycer's bots as it allows. */
    "app_limit",
    /** Nothing in the bot's name can be shown in Jira. */
    "name_unusable",
    /** Atlassian did not take the app; trying again may work. */
    "not_added",
    /** Someone uninstalled it in Jira. */
    "removed_in_jira",
  ]),
);
export type JiraAppRefusal = z.infer<typeof jiraAppRefusalSchema>;

const installKey = lazySchema(() => z.string().uuid());
/** Atlassian's own page, where an admin of the Jira site installs the bot. */
const installUrl = lazySchema(() =>
  z
    .url({ protocol: /^https$/, hostname: /^developer\.atlassian\.com$/ })
    .max(4096),
);
const siteUrl = lazySchema(() =>
  z.url({ protocol: /^https$/, hostname: /^[a-z0-9.-]+$/ }).max(2048),
);

/** This deployment can't put bots in Jira this way. */
const unavailableSchema = lazySchema(() =>
  z.strictObject({ state: z.literal("unavailable") }),
);
const noneSchema = lazySchema(() =>
  z.strictObject({
    state: z.literal("none"),
    refusal: jiraAppRefusalSchema.nullable(),
  }),
);
/** A Connect is running, here or in another window. */
const creatingSchema = lazySchema(() =>
  z.strictObject({ state: z.literal("creating"), installKey }),
);
/** An admin of the Jira site has to press Install on Atlassian's page. */
const installSchema = lazySchema(() =>
  z.strictObject({
    state: z.literal("install"),
    installKey,
    url: installUrl,
  }),
);
/**
 * It was installed in a Jira this environment has no bot in yet. Anyone who has
 * the link can install it, so someone who may change the bot says which Jira is
 * theirs. A Jira that already has a bot of this environment connects by itself.
 */
const confirmSchema = lazySchema(() =>
  z.strictObject({
    state: z.literal("confirm"),
    installKey,
    url: installUrl,
    siteUrls: z.array(siteUrl).min(1).max(10),
  }),
);
const connectedSchema = lazySchema(() =>
  z.strictObject({
    state: z.literal("connected"),
    installKey,
    /** The name people see and mention in Jira. */
    name: z.string().min(1).max(80),
    siteUrl,
    /**
     * Atlassian's page with the site's installed apps. Only a Jira admin can
     * uninstall the bot there; until then its name stays in Jira's @ list.
     */
    manageUrl: z
      .url({ protocol: /^https$/, hostname: /^admin\.atlassian\.com$/ })
      .max(2048),
  }),
);

export const jiraAppStateSchema = lazySchema(() =>
  z.discriminatedUnion("state", [
    unavailableSchema,
    noneSchema,
    creatingSchema,
    installSchema,
    confirmSchema,
    connectedSchema,
  ]),
);
export type JiraAppState = z.infer<typeof jiraAppStateSchema>;

/** Every call answers with the bot in Jira as it is after the call. */
export const jiraAppResponseSchema = lazySchema(() =>
  z.strictObject({ jiraApp: jiraAppStateSchema }),
);
/** Strip additive fields when reading the unversioned session response. */
export const jiraAppResponseReaderSchema = lazySchema(() =>
  z.object({
    jiraApp: z.discriminatedUnion("state", [
      unavailableSchema.strip(),
      noneSchema.strip(),
      creatingSchema.strip(),
      installSchema.strip(),
      confirmSchema.strip(),
      connectedSchema.strip(),
    ]),
  }),
);
export type JiraAppResponse = z.infer<typeof jiraAppResponseSchema>;

/**
 * POST `channels/jira-app/disconnect`, also Cancel while Atlassian's page
 * waits. GET `channels/jira-app` and POST `channels/jira-app/connect` take the
 * bot's key.
 */
export const jiraAppDisconnectSchema = lazySchema(() =>
  connectorBotKeySchema.extend({ installKey }),
);
export type JiraAppDisconnect = z.infer<typeof jiraAppDisconnectSchema>;

/** POST `channels/jira-app/confirm`: this Jira is ours. */
export const jiraAppConfirmSchema = lazySchema(() =>
  connectorBotKeySchema.extend({ installKey, siteUrl }),
);
export type JiraAppConfirm = z.infer<typeof jiraAppConfirmSchema>;

const botInJira = lazySchema(() =>
  connectorBotKeySchema.extend({
    title: z.string().min(1).max(1_000),
    /** One this build cannot read counts as absent, as on the usage read. */
    appearance: chatAppearanceSchema.optional().catch(undefined),
    /** False: the person sees this bot but can't put it in Jira. */
    canEdit: z.boolean(),
    jiraApp: jiraAppStateSchema,
  }),
);

/**
 * GET `/api/connector-bindings/jira-apps?environmentId=`: the environment's
 * bots this person can see, each with where it stands in Jira. One read fills
 * the picker and names the bots on Atlassian's row. `available: false` has no
 * bots: this deployment can't put bots in Jira.
 */
export const jiraAppBotsResponseSchema = lazySchema(() =>
  z.strictObject({
    available: z.boolean(),
    bots: z.array(botInJira).max(1_000),
  }),
);
/** Strip additive fields when reading the unversioned session response. */
export const jiraAppBotsResponseReaderSchema = lazySchema(() =>
  z.object({
    available: z.boolean(),
    bots: z.array(
      botInJira.strip().extend({
        jiraApp: jiraAppResponseReaderSchema.shape.jiraApp,
      }),
    ),
  }),
);
export type JiraAppBotsResponse = z.infer<typeof jiraAppBotsResponseSchema>;
