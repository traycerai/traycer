import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/**
 * What a chat records about a conversation outside Traycer: where a message
 * was written, what a post became, and the quiet lines of a bot's tools
 * (`chat.subscribe@1.74`). Every key that carries one of these is optional,
 * and one a reader cannot decode reads as absent, so a later kind of place,
 * note or line costs the row nothing but that line.
 */

// One value past its limit costs the key that carries it, never the row.
export const outsideIdSchema = lazySchema(() => z.string().min(1).max(255));
export const outsideTextSchema = lazySchema(() => z.string().min(1).max(1_000));
/** The first worker that completed a service post for this arrival. */
export const workerAnswerSchema = lazySchema(() =>
  z.object({ chatId: outsideIdSchema, sendId: outsideIdSchema }),
);
export type WorkerAnswer = z.infer<typeof workerAnswerSchema>;

/** A name that may be empty: the service, or Traycer, has none for it. */
const outsideName = lazySchema(() => z.string().max(1_000));
/** A thread's first message, cut to one line. */
const threadTitle = lazySchema(() => outsideName.nullable().catch(null));
/**
 * The short name a service writes for a thread, such as an issue's key
 * ("KAN-12"). Absent where the service has none, and from an older server: the
 * place's name stands then.
 */
const threadReference = lazySchema(() =>
  z.string().min(1).max(100).optional().catch(undefined),
);
const httpsUrl = lazySchema(() =>
  z
    .url({ protocol: /^https$/ })
    .max(2_048)
    .nullable()
    .catch(null),
);

/**
 * A channel, group, chat, direct message, team, issue or project in a service.
 * `name` is what a person sees, sign included ("#eng"); a direct message's is
 * the other person's name. Empty when the service gave none.
 */
export const outsidePlaceSchema = lazySchema(() =>
  z.object({
    id: outsideIdSchema,
    name: outsideName,
    kind: z.enum([
      "public",
      "private",
      "group",
      "direct",
      "team",
      "issue",
      "project",
    ]),
    /**
     * The short name of the thread meant in it, shown instead of `name`: an
     * issue's key, "ENG-42". Absent where people know the place itself.
     */
    threadKey: outsideTextSchema.optional().catch(undefined),
  }),
);
export type OutsidePlace = z.infer<typeof outsidePlaceSchema>;

/** What a bot hears in a place or a thread. `replies` is for threads only. */
export const listeningLevelSchema = lazySchema(() =>
  z.enum(["mentions", "replies", "everything"]),
);
export type ListeningLevel = z.infer<typeof listeningLevelSchema>;

/** Where one outside message was written, on the message itself. */
export const externalMessagePlaceSchema = lazySchema(() =>
  outsidePlaceSchema.extend({
    /** The place is shared with another company. */
    shared: z.boolean(),
    thread: outsideIdSchema.nullable(),
    threadTitle,
    threadReference,
    /** The thread an answer goes to, when that is not `thread`. */
    answerIn: outsideIdSchema.optional(),
    /**
     * The service's own id of the message. Null: a note about the place or the
     * thread.
     */
    message: outsideIdSchema.nullable(),
    /** It mentions the bot, or is a direct message. */
    asked: z.boolean(),
    /**
     * Posts in a row by bots at the thread's end. Null: not in a thread, or not
     * known.
     */
    botsInARow: z.number().int().nonnegative().nullable(),
    /** Opens the message in the service. */
    url: z.string().nullable(),
  }),
);
export type ExternalMessagePlace = z.infer<typeof externalMessagePlaceSchema>;

/**
 * Something that happened in a place, where the row is not a message somebody
 * wrote. The message's `content` says the same in words, for a reader that
 * does not know the note. A level that is `null` is the default.
 */
export const externalMessageNoteSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    /** `content` is the message as it reads now. */
    z.object({ kind: z.literal("edited") }),
    z.object({ kind: z.literal("deleted") }),
    z.object({
      kind: z.literal("reaction"),
      emoji: z.string().min(1),
      removed: z.boolean(),
    }),
    z.object({ kind: z.literal("press"), label: outsideName }),
    /** The bot was added to the place, or removed from it. */
    z.object({ kind: z.literal("added") }),
    z.object({ kind: z.literal("removed") }),
    z.object({ kind: z.literal("stopped") }),
    z.object({
      kind: z.literal("level"),
      level: listeningLevelSchema.nullable(),
    }),
    /** The place came back to the bot: the worker or thread it was given to is gone. */
    z.object({
      kind: z.literal("given_back"),
      level: listeningLevelSchema.nullable(),
    }),
    /** The service sent nothing for a while. Epoch milliseconds. */
    z.object({
      kind: z.literal("paused"),
      from: z.number(),
      to: z.number(),
    }),
    /**
     * The service's events stopped at `at`, in epoch milliseconds. A person who
     * disconnected it is the sender. The connection says what is true now.
     */
    z.object({
      kind: z.literal("events_ended"),
      reason: z.enum([
        "access_ended",
        "webhook_off",
        "webhook_deleted",
        "disconnected",
      ]),
      at: z.number(),
    }),
    /** Another account of the service is connected: the bot heard `from`. */
    z.object({
      kind: z.literal("account_changed"),
      from: outsideName,
      to: outsideName,
    }),
    /**
     * The service is back after an outage, and the bot answers what was written
     * to it meanwhile. Epoch milliseconds.
     */
    z.object({
      kind: z.literal("missed"),
      from: z.number(),
      to: z.number(),
    }),
    /** `content` is the whole line, in Traycer's words. */
    z.object({ kind: z.literal("told") }),
  ]),
);
export type ExternalMessageNote = z.infer<typeof externalMessageNoteSchema>;

/**
 * Something that already happened in a service: an incident of the last days.
 * The title is plain text somebody outside wrote. `at` is epoch milliseconds;
 * `level` is in words, "High".
 */
export const pastEventSchema = lazySchema(() =>
  z.object({
    id: outsideIdSchema,
    title: outsideTextSchema,
    at: z.number(),
    level: outsideTextSchema.nullable(),
    place: outsideTextSchema.nullable(),
    url: httpsUrl,
  }),
);
export type PastEvent = z.infer<typeof pastEventSchema>;

/**
 * An event that came in while the bot's computer was off. `resolvedAt` is null
 * while it still needs someone.
 */
export const waitedEventSchema = lazySchema(() =>
  pastEventSchema
    .omit({ level: true })
    .extend({ resolvedAt: z.number().nullable() }),
);
export type WaitedEvent = z.infer<typeof waitedEventSchema>;

/** The most incidents one message lists; the service holds the rest. */
export const LISTED_INCIDENTS_MAX = 100;

/**
 * One incident of a message that stands for several. `state` is how it stood
 * when the bot was told, or how a later event left it; its `at` is when it was
 * resolved or that event came, null where the service didn't say or it was
 * still open when the bot was told.
 */
export const listedIncidentSchema = lazySchema(() =>
  pastEventSchema.extend({
    /** What people call it, "#4211". */
    reference: outsideTextSchema.nullable(),
    /** "P1". */
    priority: outsideTextSchema.nullable(),
    state: z.object({ resolved: z.boolean(), at: z.number().nullable() }),
  }),
);
export type ListedIncident = z.infer<typeof listedIncidentSchema>;

/**
 * An event a trigger brought: an issue, an alert. Title and facts are plain
 * text, never Markdown: whoever can raise an error in the customer's product
 * writes them. `batch` counts the events of one message that stands for
 * several; its times are epoch milliseconds, and `open` is how many were open
 * when the bot was told. Absent: nobody said. `waited`: it came in while the
 * bot's computer was off, between these two times. `offAt` is null where nobody
 * knows since when. `state`: what the service has told since without a message
 * of its own, an incident resolved or reopened, at the service's own time.
 * Absent: nothing. `incidents`: those a message with a `batch` stands for, the
 * ones still open first. Absent where only the message's text names them.
 */
export const externalMessageEventSchema = lazySchema(() =>
  z.object({
    title: outsideTextSchema,
    url: httpsUrl,
    /** What people call it, "CHECKOUT-42". */
    reference: outsideTextSchema.nullable(),
    facts: z.array(outsideTextSchema).max(16),
    triggers: z
      .array(z.object({ bindingId: outsideIdSchema, line: outsideTextSchema }))
      .max(64),
    batch: z
      .object({
        count: z.number().int().positive(),
        open: z.number().int().nonnegative().optional().catch(undefined),
        firstAt: z.number(),
        lastAt: z.number(),
      })
      .nullable(),
    waited: z
      .object({
        computer: outsideTextSchema,
        offAt: z.number().nullable(),
        onAt: z.number(),
      })
      .optional()
      .catch(undefined),
    state: z
      .object({ resolved: z.boolean(), at: z.number() })
      .optional()
      .catch(undefined),
    incidents: z
      .array(listedIncidentSchema)
      .min(1)
      .max(LISTED_INCIDENTS_MAX)
      .optional()
      .catch(undefined),
  }),
);
export type ExternalMessageEvent = z.infer<typeof externalMessageEventSchema>;

/**
 * The outside message a block answers: the id of its own row in this chat.
 * Never stamped on a turn that holds anything from Traycer.
 */
export const answersEventSchema = lazySchema(() =>
  z.object({ messageId: outsideIdSchema }),
);
export type AnswersEvent = z.infer<typeof answersEventSchema>;

/**
 * Why a post did not go out. `refused` is the service's own refusal, with its
 * few words in `reason`. Trying again can help with `no_answer` and
 * `not_in_place` only.
 */
export const connectorPostCauseSchema = lazySchema(() =>
  z.enum(["no_answer", "not_in_place", "place_archived", "refused"]),
);
export type ConnectorPostCause = z.infer<typeof connectorPostCauseSchema>;

/**
 * A message a bot posted into a service, on the `traycer_post` call that sent
 * it: what the line under the post says. A reaction, and a change to an
 * earlier post, carry none. `text` and `files` show what was to be posted.
 */
export const connectorPostStampSchema = lazySchema(() =>
  z.object({
    sendId: outsideIdSchema,
    provider: outsideIdSchema,
    place: outsidePlaceSchema,
    thread: outsideIdSchema.nullable(),
    threadReference,
    /** `checking`: the service has not confirmed it yet. */
    status: z.enum(["posted", "checking", "failed"]),
    /** Set exactly when `status` is `failed`. */
    cause: connectorPostCauseSchema.nullable(),
    reason: z.string().nullable(),
    text: z.string().nullable(),
    files: z.array(z.string()),
    /** Opens the posted message in the service. */
    url: z.string().nullable(),
    /** A person closed the line of a failed post. */
    dismissed: z.boolean(),
  }),
);
export type ConnectorPostStamp = z.infer<typeof connectorPostStampSchema>;

/** Who hears a place or gets a trigger's events: a worker or a thread. `null` elsewhere means the bot. */
export const connectorReceiverSchema = lazySchema(() =>
  z.object({ chatId: outsideIdSchema, name: outsideName }),
);
export type ConnectorReceiver = z.infer<typeof connectorReceiverSchema>;

/** A past event a person has their bot try (`triedEventOf`). */
export const triedEventSchema = lazySchema(() =>
  pastEventSchema.extend({ provider: outsideIdSchema }),
);
export type TriedEvent = z.infer<typeof triedEventSchema>;

/** As many triggers as a receiver's card lists. */
export const RECEIVED_TRIGGERS_MAX = 10;

/**
 * The one quiet line a bot's tool call leaves in the conversation, or its list
 * of past events (`recent`, `waited`).
 */
export const connectorLineSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    /** A trigger the bot set. `line` is the server's words for it. */
    z.object({
      kind: z.literal("watching"),
      provider: outsideIdSchema,
      bindingId: outsideIdSchema,
      line: outsideTextSchema,
      /**
       * The binding's `originRef` when it was set. A replacement keeps the
       * binding's id and changes this. Absent from an older host.
       */
      originRef: outsideIdSchema.optional(),
    }),
    /** All triggers of a service got another receiver. */
    z.object({
      kind: z.literal("receiver"),
      provider: outsideIdSchema,
      receiver: connectorReceiverSchema.nullable(),
      /**
       * What the receiver gets from now on: everything new in the service, or
       * the server's words for each of its running triggers. Absent from an
       * older host, for a service without a card, and where no trigger runs or
       * more do than a card lists.
       */
      gets: z
        .union([
          z.literal("all"),
          z.array(outsideTextSchema).min(1).max(RECEIVED_TRIGGERS_MAX),
        ])
        .optional()
        .catch(undefined),
    }),
    /** What became of a change the bot asked a person about. */
    z.object({
      kind: z.literal("changed"),
      provider: outsideIdSchema,
      outcome: z.enum(["done", "declined", "failed", "unknown"]),
      line: outsideTextSchema,
      url: httpsUrl,
      /** The action the person allowed for good with this answer. */
      always: outsideIdSchema.nullable(),
    }),
    /** What the bot hears in a place now, "#sentry-alerts → Sentry triage". */
    z.object({
      kind: z.literal("place"),
      provider: outsideIdSchema,
      place: outsidePlaceSchema,
      thread: outsideIdSchema.nullable(),
      threadTitle,
      level: listeningLevelSchema.nullable(),
      receiver: connectorReceiverSchema.nullable(),
    }),
    /** Past events the person can have the bot try, newest first. */
    z.object({
      kind: z.literal("recent"),
      provider: outsideIdSchema,
      events: z.array(pastEventSchema).min(1).max(10),
    }),
    /** What came in while the bot's computer was off, oldest first. */
    z.object({
      kind: z.literal("waited"),
      provider: outsideIdSchema,
      events: z.array(waitedEventSchema).min(1).max(10),
    }),
  ]),
);
export type ConnectorLine = z.infer<typeof connectorLineSchema>;

/**
 * A change in a service that waits for a person's yes. Every word is the
 * server's. `always`: the action a person can allow for good, and its button.
 * `acceptsAlways`: true when the computer accepts `decision: "allowAlways"`
 * after the app saves the standing yes and records `always` on the finished
 * line even when the change fails or goes unanswered; absent on an older
 * computer, which accepts only `"allowOnce"`.
 */
export const chatRequestChangeSchema = lazySchema(() =>
  z.object({
    provider: outsideIdSchema,
    question: outsideTextSchema,
    subject: outsideTextSchema,
    url: httpsUrl,
    always: z
      .object({ action: outsideIdSchema, label: outsideTextSchema })
      .nullable(),
    acceptsAlways: z.boolean().optional().catch(undefined),
  }),
);
export type ChatRequestChange = z.infer<typeof chatRequestChangeSchema>;

/** A number of posts; `more` when the service holds more than were counted ("200+"). */
export const outsidePostCountSchema = lazySchema(() =>
  z.object({ count: z.number().int().nonnegative(), more: z.boolean() }),
);
export type OutsidePostCount = z.infer<typeof outsidePostCountSchema>;

/**
 * A bot asks to hear more in a place where a person turned it down. `posts`
 * is what the place carried in the last 24 hours, `null` when not known.
 */
export const chatRequestListeningSchema = lazySchema(() =>
  z.object({
    provider: outsideIdSchema,
    place: outsidePlaceSchema,
    thread: outsideIdSchema.nullable(),
    threadTitle,
    level: listeningLevelSchema,
    posts: outsidePostCountSchema.nullable(),
    receiver: connectorReceiverSchema.nullable(),
  }),
);
export type ChatRequestListening = z.infer<typeof chatRequestListeningSchema>;
