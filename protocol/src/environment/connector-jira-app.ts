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
/**
 * Strip additive fields when reading the unversioned session response. A bot
 * whose state this build cannot read is `unavailable` to it, and that one alone.
 */
export const jiraAppResponseReaderSchema = lazySchema(() =>
  z.object({
    jiraApp: z
      .discriminatedUnion("state", [
        unavailableSchema.strip(),
        noneSchema.strip(),
        creatingSchema.strip(),
        installSchema.strip(),
        confirmSchema.strip(),
        connectedSchema.strip(),
      ])
      .catch({ state: "unavailable" }),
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

/** The most bots one list has. It is as many as "Add a bot" offers. */
export const JIRA_APP_BOTS_MAX = 2_000;

/**
 * GET `/api/connector-bindings/jira-apps?environmentId=`: the environment's
 * bots in Jira that this person can see, then the other bots they can change,
 * each with where it stands in Jira. One read fills the picker and names the
 * bots on Atlassian's row. The list ends at {@link JIRA_APP_BOTS_MAX}.
 * `available: false` has no bots: this deployment can't put bots in Jira.
 */
export const jiraAppBotsResponseSchema = lazySchema(() =>
  z.strictObject({
    available: z.boolean(),
    bots: z.array(botInJira).max(JIRA_APP_BOTS_MAX),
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

/** "Reviewer, Triage and 4 more": the bots by name, as far as they are known. */
function botNames(names: readonly string[], count: number): string {
  const shown = names.slice(0, 3);
  if (shown.length === 0) return count === 1 ? "1 bot" : `${count} bots`;
  return inWords(
    count > shown.length ? [...shown, `${count - shown.length} more`] : shown,
  );
}

/** "a", "a and b", "a, b and c". */
function inWords(parts: readonly string[]): string {
  return parts.length === 1
    ? parts[0]
    : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/**
 * A trigger of a bot in Jira, as the person made it: one place, and the kinds
 * of event it sends. `place` is null where its name can't be read.
 */
export interface JiraAppTrigger {
  readonly kinds: readonly string[];
  readonly place: string | null;
}

/** What each trigger sends the bot. Mentions and replies aren't triggers. */
const TRIGGER_EVENTS: ReadonlyMap<string, string> = new Map([
  ["issue.created", "new issues"],
  ["issue.assigned", "assigned issues"],
  ["issue.transitioned", "status changes"],
]);

export function isJiraTriggerKind(kind: string): boolean {
  return TRIGGER_EVENTS.has(kind);
}

/** ", and new issues in Support stop": one or two by name, more by number. */
function triggersStop(triggers: readonly JiraAppTrigger[]): string {
  if (triggers.length === 0) return "";
  const named = triggers.flatMap(({ kinds, place }) => {
    const events = kinds.flatMap((kind) => TRIGGER_EVENTS.get(kind) ?? []);
    return events.length === 0 || place === null
      ? []
      : [`${inWords(events)} in ${place}`];
  });
  if (triggers.length <= 2 && named.length === triggers.length)
    return `, and ${named.join(" and ")} stop`;
  return triggerCountStops(triggers.length);
}

function triggerCountStops(count: number | undefined): string {
  if (count === undefined || count === 0) return "";
  return count === 1 ? ", and 1 trigger stops" : `, and ${count} triggers stop`;
}

function oneBotLeaves(bot: string, alsoStops: string): string {
  return `${bot} stops answering in Jira now${alsoStops}. Its name stays in Jira's @ list until a Jira admin uninstalls it.`;
}

/** A Jira site by its whole address: "acme.atlassian.net". */
export function jiraSiteAddress(siteUrl: string): string {
  return new URL(siteUrl).hostname;
}

/** What the app and the dashboard say about a bot in Jira. */
export const JIRA_APP_COPY = {
  whichBot: "Which bot should be in Jira?",
  add: "Add",
  addBot: "Add a bot",
  noBots: "There is no bot you can add.",
  botsFailed: "Couldn't load your bots.",
  connectTools: "Connect tools",
  /** The same as an answer to `whichBot`. */
  toolsAlone: "No bot, just let chats use Jira and Confluence",
  ownName: "Give it its own name",
  adding: (bot: string) => `Add ${bot} to Jira`,
  continuing: (bot: string) => `Continue adding ${bot} to Jira`,
  creating: "Getting Atlassian's page ready",
  install: "Press Get app and Install on Atlassian's page",
  /** To someone who can't change the bot, and under its name in the picker. */
  waiting: "Waiting for a Jira admin",
  openPage: "Open Atlassian's page",
  /** Once `openPage` was pressed. */
  openPageAgain: "Open again",
  copyLink: "Copy link for a Jira admin",
  /** Under a waiting bot's name, with `continueAdding` as its button. */
  installed: (siteUrls: readonly string[]) =>
    siteUrls.length === 1
      ? `Installed in ${jiraSiteAddress(siteUrls[0])}`
      : "Installed in several Jiras",
  continueAdding: "Continue",
  confirm: (siteUrl: string) =>
    `Installed in ${jiraSiteAddress(siteUrl)}. Is this your Jira?`,
  confirmOne: "Installed in several Jiras. Which is yours?",
  confirmed: "Yes, connect",
  /** `siteUrl` only where the environment has bots in more than one Jira. */
  connected: (name: string, siteUrl: string | null) =>
    siteUrl === null ? `@${name}` : `@${name} · ${jiraSiteAddress(siteUrl)}`,
  copyMention: (name: string) => `Copy @${name}`,
  openApps: "Open Jira's apps",
  remove: "Remove from Jira",
  removeAsked: (name: string) => `Remove ${name} from Jira?`,
  disconnectAsked: (team: string | null) =>
    team === null ? "Disconnect Jira?" : `Disconnect Jira for ${team}?`,
  /** What Remove costs. `openApps` follows it as a link. */
  removing: (name: string, triggers: readonly JiraAppTrigger[]) =>
    oneBotLeaves(name, triggersStop(triggers)),
  allProjects: "all projects",
  /** What Disconnect costs, with the same link after it. */
  leaving: (
    names: readonly string[],
    count: number,
    triggers: number | undefined,
  ) => {
    const bots = botNames(names, count);
    const alsoStops = triggerCountStops(triggers);
    return count === 1
      ? oneBotLeaves(bots, alsoStops)
      : `${bots} stop answering in Jira now${alsoStops}. Their names stay in Jira's @ list until a Jira admin uninstalls them.`;
  },
  refused: {
    app_limit: "Traycer can't add another bot to Jira right now",
    name_unusable: "This name can't be shown in Jira",
    not_added: "Couldn't add it to Jira",
    removed_in_jira: "Removed in Jira",
  } satisfies Record<JiraAppRefusal, string>,
  addAgain: "Add again",
} as const;
