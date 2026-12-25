import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  connectorBotAddressSchema,
  connectorBotKeySchema,
} from "@traycer/protocol/environment/connector-bot-settings";

/**
 * A bot's own app in Microsoft Teams, and the environment's connection to the
 * organization it lives in. A server without these routes answers 404, which
 * reads as `unavailable`: the bot keeps the row for the shared app.
 */

const installKey = lazySchema(() => z.string().uuid());
const personName = lazySchema(() => z.string().min(1).max(256));
/** What a person sees in Teams: a team, an organization or the bot there. */
const teamsName = lazySchema(() => z.string().min(1).max(256));
const httpsUrl = lazySchema(() =>
  z.url({ protocol: /^https$/, hostname: z.regexes.domain }).max(2048),
);

/**
 * How much of the organization Traycer may use. `full`: a Global administrator
 * accepted once, and Traycer adds bots itself. `each`: a person sends each bot
 * in, a Teams administrator publishes it, and people add it inside Teams.
 */
export const teamsAccessSchema = lazySchema(() => z.enum(["full", "each"]));
export type TeamsAccess = z.infer<typeof teamsAccessSchema>;

/**
 * What a copied request asks the other person for; the app writes its words.
 * `link` is what the text ends with.
 */
export const teamsRequestSchema = lazySchema(() =>
  z.strictObject({
    ask: z.enum([
      /** A Global administrator approves Traycer for every bot. */
      "full",
      /** An administrator lets this person send bots in, nothing else. */
      "submit",
      /** A Teams administrator publishes this one bot. */
      "publish",
      /** The administrator whose sign-in ended signs in again. */
      "sign_in",
      /** A Teams administrator allows custom apps. */
      "custom_apps",
      /** A team's owner adds the bot to it. */
      "add",
    ]),
    link: httpsUrl,
  }),
);
export type TeamsRequest = z.infer<typeof teamsRequestSchema>;

/** Why a bot has no app after a Connect; the bot's row says it in one line. */
export const teamsAppRefusalSchema = lazySchema(() =>
  z.enum([
    /** The organization blocks custom apps in Teams. */
    "custom_apps_off",
    /** The account that approved can't add apps to Teams. */
    "account_cannot_add",
  ]),
);
export type TeamsAppRefusal = z.infer<typeof teamsAppRefusalSchema>;

/** The bot answers here through the shared app, or this server has no apps. */
const unavailableSchema = lazySchema(() =>
  z.strictObject({ state: z.literal("unavailable") }),
);
const notConnectedSchema = lazySchema(() =>
  z.strictObject({
    state: z.literal("not_connected"),
    /** Whom to ask, for someone who can't change connectors. */
    askName: personName.nullable(),
  }),
);
/** An administrator was asked, for the organization or for one person. */
const askedSchema = lazySchema(() =>
  z.strictObject({
    state: z.literal("asked"),
    /** The link still works after `refused`. */
    answer: z.enum(["waiting", "refused"]),
    /** Null for a reader who can't copy it. */
    request: teamsRequestSchema.nullable(),
  }),
);
/**
 * A sign-in that Traycer needs is missing. Bots already in Teams keep working.
 * With a request, someone else has to sign in.
 */
const signInSchema = lazySchema(() =>
  z.strictObject({
    state: z.literal("sign_in"),
    reason: z.enum(["ended", "approved"]),
    name: personName.nullable(),
    request: teamsRequestSchema.nullable(),
  }),
);
/**
 * The bot's app sign_in also carries how much access there is, as `none` does,
 * so the row says "Sign in to choose teams" for full access and "Sign in to
 * add …" for less.
 */
const appSignInSchema = lazySchema(() =>
  signInSchema.extend({ access: teamsAccessSchema }),
);

/** Connected, and this bot has no app yet. */
const noneSchema = lazySchema(() =>
  z.strictObject({
    state: z.literal("none"),
    access: teamsAccessSchema,
    refusal: teamsAppRefusalSchema.nullable(),
    /** The organization of `custom_apps_off`, the person of `account_cannot_add`. */
    refusalName: teamsName.nullable(),
    request: teamsRequestSchema.nullable(),
  }),
);
/** The app is being made, here or in another window. */
const creatingSchema = lazySchema(() =>
  z.strictObject({ state: z.literal("creating"), installKey }),
);
/** `each`: sent in, and a Teams administrator hasn't decided. */
const submittedSchema = lazySchema(() =>
  z.strictObject({
    state: z.literal("submitted"),
    installKey,
    answer: z.enum(["waiting", "refused"]),
    /** Null for a reader who can't copy it: no Copy request and no Cancel. */
    request: teamsRequestSchema.nullable(),
  }),
);
export const teamsAppTeamSchema = lazySchema(() =>
  z.strictObject({
    /** The group behind the team, as Microsoft names it. */
    teamId: z.string().uuid(),
    name: teamsName,
    /** `failed`: Teams did not take the bot in, and nothing is being tried. */
    state: z.enum(["adding", "added", "failed"]),
    /** False where the bot hears only what mentions it. */
    hearsAll: z.boolean(),
  }),
);
export type TeamsAppTeam = z.infer<typeof teamsAppTeamSchema>;
/** The app is in the organization. Whether it is in a team is `teams`. */
const connectedSchema = lazySchema(() =>
  z.strictObject({
    state: z.literal("connected"),
    installKey,
    access: teamsAccessSchema,
    /** The name people see in Teams, which can differ from the bot's. */
    name: teamsName,
    teams: z.array(teamsAppTeamSchema).max(1_000),
    /** It was in a team once, and someone removed it from the last one there. */
    removedInTeams: z.boolean(),
    /** Teams has delivered something to this bot, so it is shown there. */
    reached: z.boolean(),
    /** A new name, picture or description on its way. */
    change: z.enum(["asked", "sent"]).nullable(),
    /** The bot in Teams; null while it is in no team. */
    openUrl: httpsUrl.nullable(),
    /** Teams' own window for adding it to a team. */
    addUrl: httpsUrl.nullable(),
    /** `each`: what to copy for a Teams administrator or a team's owner. */
    request: teamsRequestSchema.nullable(),
  }),
);

export const teamsAppStateSchema = lazySchema(() =>
  z.discriminatedUnion("state", [
    unavailableSchema,
    notConnectedSchema,
    askedSchema,
    appSignInSchema,
    noneSchema,
    creatingSchema,
    submittedSchema,
    connectedSchema,
  ]),
);
export type TeamsAppState = z.infer<typeof teamsAppStateSchema>;

/** Every call about a bot's app answers with it as it is after the call. */
export const teamsAppResponseSchema = lazySchema(() =>
  z.strictObject({
    teamsApp: teamsAppStateSchema,
    /** The environment Teams is connected for. Null only for a server with no
     * teams-app routes, whose 404 the client reads as `unavailable`. */
    environmentId: z.string().min(1).nullable(),
    /** What a trip or a request begun on the bot's row names it by. */
    botAddress: connectorBotAddressSchema.nullable(),
  }),
);
export type TeamsAppResponse = z.infer<typeof teamsAppResponseSchema>;
const requestReaderSchema = lazySchema(() => teamsRequestSchema.strip());
/** Strips additive fields of the unversioned session response. */
export const teamsAppResponseReaderSchema = lazySchema(() =>
  z.object({
    teamsApp: z.discriminatedUnion("state", [
      unavailableSchema.strip(),
      notConnectedSchema.strip(),
      askedSchema.strip().extend({ request: requestReaderSchema.nullable() }),
      appSignInSchema
        .strip()
        .extend({ request: requestReaderSchema.nullable() }),
      noneSchema.strip().extend({ request: requestReaderSchema.nullable() }),
      creatingSchema.strip(),
      submittedSchema
        .strip()
        .extend({ request: requestReaderSchema.nullable() }),
      connectedSchema.strip().extend({
        teams: z.array(teamsAppTeamSchema.strip()).max(1_000),
        request: requestReaderSchema.nullable(),
      }),
    ]),
    environmentId: z.string().min(1).nullable(),
    botAddress: connectorBotAddressSchema.nullable(),
  }),
);

/**
 * `GET channels/teams-app/teams`: the teams a person can tick. They are the
 * teams of the one who connected, and every team the bot is in already.
 */
const teamChoiceSchema = lazySchema(() =>
  z.strictObject({ teamId: z.string().uuid(), name: teamsName }),
);
export type TeamsTeamChoice = z.infer<typeof teamChoiceSchema>;
export const teamsAppChoicesResponseSchema = lazySchema(() =>
  z.strictObject({
    /** Whose teams these are, for a search that finds nothing. */
    ofName: personName.nullable(),
    choices: z.array(teamChoiceSchema).max(1_000),
  }),
);
export const teamsAppChoicesResponseReaderSchema = lazySchema(() =>
  teamsAppChoicesResponseSchema.strip().extend({
    choices: z.array(teamChoiceSchema.strip()).max(1_000),
  }),
);
export type TeamsAppChoices = z.infer<typeof teamsAppChoicesResponseSchema>;

/**
 * `full`, POST `channels/teams-app/teams`: adds the bot to teams and takes it
 * out of others. The first one makes the bot's app.
 */
export const teamsAppTeamsWriteSchema = lazySchema(() =>
  connectorBotKeySchema.extend({
    /** The app the person saw; null when the bot had none. */
    installKey: installKey.nullable(),
    add: z.array(z.string().uuid()).max(100),
    remove: z.array(z.string().uuid()).max(100),
  }),
);
export type TeamsAppTeamsWrite = z.infer<typeof teamsAppTeamsWriteSchema>;

/**
 * POST `channels/teams-app/disconnect`: Remove, and Cancel while the app is
 * made or waits. GET `channels/teams-app` and POST `channels/teams-app/submit`
 * (`each`: send the bot in, also once more after a refusal) take the bot's key.
 */
export const teamsAppDisconnectSchema = lazySchema(() =>
  connectorBotKeySchema.extend({ installKey }),
);
export type TeamsAppDisconnect = z.infer<typeof teamsAppDisconnectSchema>;

/**
 * The install key of the in-use row that counts the bots with an app of their
 * own. The shared app's row keeps its install's key.
 */
export const TEAMS_OWN_APPS_USAGE_KEY = "own-apps";

/** Teams in this environment, for the row in Settings. */
const environmentConnectedSchema = lazySchema(() =>
  z.strictObject({
    state: z.literal("connected"),
    access: teamsAccessSchema,
    organization: teamsName.nullable(),
    /** `each`, while a Global administrator is asked for full access. */
    fullAsked: askedSchema.omit({ state: true }).nullable(),
    /** A sign-in ended: no bot can be added, renamed or taken out until then. */
    signIn: signInSchema.omit({ state: true }).nullable(),
  }),
);
export const teamsConnectionSchema = lazySchema(() =>
  z.discriminatedUnion("state", [
    unavailableSchema,
    notConnectedSchema,
    askedSchema,
    signInSchema,
    environmentConnectedSchema,
  ]),
);
export type TeamsConnection = z.infer<typeof teamsConnectionSchema>;

/** authn, `/api/v3/environments/:environmentId/connector-installs/teams/connection`. */
export const teamsConnectionResponseSchema = lazySchema(() =>
  z.strictObject({ teams: teamsConnectionSchema }),
);
export const teamsConnectionResponseReaderSchema = lazySchema(() =>
  z.object({
    teams: z.discriminatedUnion("state", [
      unavailableSchema.strip(),
      notConnectedSchema.strip(),
      askedSchema.strip().extend({ request: requestReaderSchema.nullable() }),
      signInSchema.strip().extend({ request: requestReaderSchema.nullable() }),
      environmentConnectedSchema.strip().extend({
        fullAsked: askedSchema
          .omit({ state: true })
          .strip()
          .extend({ request: requestReaderSchema.nullable() })
          .nullable(),
        signIn: signInSchema
          .omit({ state: true })
          .strip()
          .extend({ request: requestReaderSchema.nullable() })
          .nullable(),
      }),
    ]),
  }),
);
/**
 * POST to the same path. `ask_full` makes a link for a Global administrator;
 * `cancel` ends the link that waits, and the connection with it unless the
 * organization is connected already.
 */
export const teamsConnectionActionSchema = lazySchema(() =>
  z.discriminatedUnion("action", [
    z.strictObject({
      action: z.literal("ask_full"),
      /** As on a trip: the bot whose row it is copied from. */
      botAddress: connectorBotAddressSchema.optional(),
    }),
    z.strictObject({ action: z.literal("cancel") }),
  ]),
);
export type TeamsConnectionAction = z.infer<typeof teamsConnectionActionSchema>;
