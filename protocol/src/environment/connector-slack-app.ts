import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { connectorBotKeySchema } from "@traycer/protocol/environment/connector-bot-settings";

/**
 * A bot's own Slack app. Served beside the channels list, never inside it: an
 * app that does not know these routes keeps reading the list it knows, where
 * the bot is an enabled handle. A server without them answers 404, which reads
 * as `unavailable`.
 */

/** Why a bot has no app after a Connect; the bot's row says it in one line. */
export const slackAppRefusalSchema = lazySchema(() =>
  z.enum([
    /** Nothing in the name can be written in Slack. */
    "name_needs_latin",
    /** Slack keeps this name for itself. */
    "name_reserved",
    /** An admin of the workspace turned the app down. */
    "admin_denied",
    /** The workspace holds as many apps as Slack allows it. */
    "app_limit",
    /** The person who connected Slack is a guest there. */
    "guest",
  ]),
);
export type SlackAppRefusal = z.infer<typeof slackAppRefusalSchema>;

const slackUrl = lazySchema(() =>
  z
    .string()
    .url()
    .max(2048)
    .refine((value) => {
      const { protocol, hostname } = new URL(value);
      return (
        protocol === "https:" &&
        (hostname === "slack.com" || hostname.endsWith(".slack.com"))
      );
    }, "not a Slack page"),
);
const installKey = lazySchema(() => z.string().uuid());

/** The bot answers here with its handle, or cannot have its own app. */
const unavailableSchema = lazySchema(() =>
  z.strictObject({ state: z.literal("unavailable") }),
);
/**
 * A person has to pass Slack's own page once before a Connect can work: Slack is
 * not connected here, or was before bots could have their own apps, or the
 * person who connected it lost their access.
 */
const signInSchema = lazySchema(() =>
  z.strictObject({ state: z.literal("sign_in") }),
);
const noneSchema = lazySchema(() =>
  z.strictObject({
    state: z.literal("none"),
    refusal: slackAppRefusalSchema.nullable(),
  }),
);
/** A Connect is running, here or in another window. */
const creatingSchema = lazySchema(() =>
  z.strictObject({ state: z.literal("creating"), installKey }),
);
/** Slack asked the workspace's admins. */
const waitingSchema = lazySchema(() =>
  z.strictObject({ state: z.literal("waiting"), installKey }),
);
/** Slack wants a person to install the app on its own page. */
const installSchema = lazySchema(() =>
  z.strictObject({ state: z.literal("install"), installKey, url: slackUrl }),
);
const connectedSchema = lazySchema(() =>
  z.strictObject({
    state: z.literal("connected"),
    installKey,
    /** The name people see in Slack, which can differ from the bot's. */
    name: z.string().min(1).max(80),
    openUrl: slackUrl,
  }),
);

export const slackAppStateSchema = lazySchema(() =>
  z.discriminatedUnion("state", [
    unavailableSchema,
    signInSchema,
    noneSchema,
    creatingSchema,
    waitingSchema,
    installSchema,
    connectedSchema,
  ]),
);
export type SlackAppState = z.infer<typeof slackAppStateSchema>;

/** Every call answers with the bot's app as it is after the call. */
export const slackAppResponseSchema = lazySchema(() =>
  z.strictObject({ slackApp: slackAppStateSchema }),
);
/** Strip additive fields when reading the unversioned session response. */
export const slackAppResponseReaderSchema = lazySchema(() =>
  z.object({
    slackApp: z.discriminatedUnion("state", [
      unavailableSchema.strip(),
      signInSchema.strip(),
      noneSchema.strip(),
      creatingSchema.strip(),
      waitingSchema.strip(),
      installSchema.strip(),
      connectedSchema.strip(),
    ]),
  }),
);
export type SlackAppResponse = z.infer<typeof slackAppResponseSchema>;

/**
 * POST `channels/slack-app/disconnect`, also Cancel while a Connect waits. GET
 * `channels/slack-app` and POST `channels/slack-app/connect` take the bot's key.
 */
export const slackAppDisconnectSchema = lazySchema(() =>
  connectorBotKeySchema.extend({ installKey }),
);
export type SlackAppDisconnect = z.infer<typeof slackAppDisconnectSchema>;
