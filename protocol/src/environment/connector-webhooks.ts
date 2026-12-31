import { v5 as uuidv5 } from "uuid";
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { CONNECTOR_INSTRUCTION_MAX } from "@traycer/protocol/environment/connector-bindings";
import { connectorBotKeySchema } from "@traycer/protocol/environment/connector-bot-settings";

/**
 * A bot's webhooks. A person's app calls traycer-server under
 * `/api/connector-bindings/webhooks`; the bot's computer calls
 * `/api/connector-events/webhooks/set`. A webhook is one binding of the
 * provider `webhook`, named by its `bindingId`. Server serializers are strict;
 * readers project the known fields of an answer that may gain more.
 *
 * Only `connectorWebhookKeyRevealResponseSchema` ever carries a key, and only
 * a read by a person who may edit the bot carries an address.
 */

const identifier = lazySchema(() => z.string().min(1).max(255));
const bindingId = lazySchema(() => z.string().uuid());
const requestId = lazySchema(() =>
  z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, "not a request id"),
);
const instant = lazySchema(() => z.string().datetime({ offset: true }));
const count = lazySchema(() => z.number().int().nonnegative());

export const connectorWebhookNameSchema = lazySchema(() =>
  z
    .string()
    .regex(/^[^\r\n\u2028\u2029]+$/u)
    .trim()
    .min(1)
    .max(80),
);

/** What the bot does with each request. Empty when the person cleared it. */
export const connectorWebhookInstructionSchema = lazySchema(() =>
  z.string().trim().max(CONNECTOR_INSTRUCTION_MAX),
);

/**
 * How a sender proves itself: with Traycer's key, with a secret the sending
 * tool made, or with nothing but the address.
 */
export const connectorWebhookKeyKindSchema = lazySchema(() =>
  z.enum(["key", "tool", "none"]),
);
export type ConnectorWebhookKeyKind = z.infer<
  typeof connectorWebhookKeyKindSchema
>;

const toolSecret = lazySchema(() => z.string().trim().min(1).max(1_024));

/** Why a request was turned away before it could reach the bot. */
export const connectorWebhookRefusalReasonSchema = lazySchema(() =>
  z.enum([
    "wrong_key",
    /** The key that Replace ended, for a week after. */
    "old_key",
    "no_key",
    "signature_not_recognised",
    "too_large",
    "not_a_post",
  ]),
);
export type ConnectorWebhookRefusalReason = z.infer<
  typeof connectorWebhookRefusalReasonSchema
>;

const waitingSchema = lazySchema(() =>
  z.strictObject({ count: count.min(1), since: instant }),
);
const lastRefusedSchema = lazySchema(() =>
  z.strictObject({
    at: instant,
    reason: connectorWebhookRefusalReasonSchema,
  }),
);
const changedSchema = lazySchema(() =>
  z.strictObject({ what: z.enum(["key", "address"]), at: instant }),
);

export const connectorWebhookSchema = lazySchema(() =>
  z.strictObject({
    bindingId,
    name: connectorWebhookNameSchema,
    instruction: connectorWebhookInstructionSchema,
    state: z.enum(["active", "paused"]),
    keyKind: connectorWebhookKeyKindSchema,
    /**
     * The last four characters of Traycer's key. Null for the other kinds and
     * for a reader who may not edit the bot.
     */
    keyHint: z.string().length(4).nullable(),
    /** Null for a reader who may not edit the bot. */
    address: z
      .url({ protocol: /^https?$/ })
      .max(2_048)
      .nullable(),
    /** The address with all but its last four characters masked. */
    addressHint: z.string().min(1).max(512),
    /** The worker or thread that gets the requests; null is the bot itself. */
    receiverChatId: identifier.nullable(),
    origin: z.enum(["chat", "manual"]),
    /** Accepted requests that have not reached the bot's computer yet. */
    waiting: waitingSchema.nullable(),
    /** Requests a pause or expiry held back since the last delivered one. */
    notDelivered: count,
    /** The latest delivered request. A test is never one. */
    lastDelivered: instant.nullable(),
    lastTest: instant.nullable(),
    /** The latest request, when it was refused; null once a later one was not. */
    lastRefused: lastRefusedSchema.nullable(),
    /** The latest Replace, until a request arrives after it. */
    changed: changedSchema.nullable(),
    /** The version `PUT /api/connector-bindings/state` compares. */
    updatedAt: instant,
  }),
);
export type ConnectorWebhook = z.infer<typeof connectorWebhookSchema>;

const connectorWebhookReaderSchema = lazySchema(() =>
  connectorWebhookSchema.strip().extend({
    waiting: waitingSchema.strip().nullable(),
    lastRefused: lastRefusedSchema.strip().nullable(),
    changed: changedSchema.strip().nullable(),
  }),
);

/** `GET /`: the query is the bot's key. Oldest first. */
export const connectorWebhooksResponseSchema = lazySchema(() =>
  z.strictObject({ webhooks: z.array(connectorWebhookSchema).max(1_000) }),
);
export const connectorWebhooksResponseReaderSchema = lazySchema(() =>
  z.object({ webhooks: z.array(connectorWebhookReaderSchema).max(1_000) }),
);

/** Every write but Remove and Send to bot answers with the webhook after it. */
export const connectorWebhookAnswerSchema = lazySchema(() =>
  z.strictObject({ webhook: connectorWebhookSchema }),
);
export const connectorWebhookAnswerReaderSchema = lazySchema(() =>
  z.object({ webhook: connectorWebhookReaderSchema }),
);

export const connectorWebhookParamsSchema = lazySchema(() =>
  z.strictObject({ bindingId }),
);
export const connectorWebhookRequestParamsSchema = lazySchema(() =>
  z.strictObject({ bindingId, requestId }),
);

/**
 * `POST /`. The caller makes `bindingId`, so a repeat answers with the webhook
 * the first call added. Without a name the server picks the next free
 * "Webhook"; without an instruction, its first one.
 */
export const connectorWebhookCreateSchema = lazySchema(() => {
  const added = connectorBotKeySchema.extend({
    bindingId,
    name: connectorWebhookNameSchema.nullable(),
    instruction: connectorWebhookInstructionSchema.nullable(),
    /** The worker or thread that gets the requests; null is the bot itself. */
    receiverChatId: identifier.nullable(),
  });
  return z.discriminatedUnion("keyKind", [
    added.extend({
      keyKind: z.literal("key"),
      /** Always allow: this bot may add the next ones without asking. */
      always: z.literal(true).optional(),
    }),
    added.extend({ keyKind: z.literal("tool"), toolSecret }),
    added.extend({ keyKind: z.literal("none") }),
  ]);
});
export type ConnectorWebhookCreate = z.infer<
  typeof connectorWebhookCreateSchema
>;

const webhookText = lazySchema(() =>
  z.strictObject({
    name: connectorWebhookNameSchema,
    instruction: connectorWebhookInstructionSchema,
  }),
);

/**
 * `PATCH /:bindingId`. `from` is what the person started from: when the stored
 * words are neither those nor the new ones, the answer is a 409
 * `CONNECTOR_BINDING_STALE`. A pause in between is no conflict.
 */
export const connectorWebhookUpdateSchema = lazySchema(() =>
  connectorBotKeySchema.extend({
    ...webhookText.shape,
    from: webhookText,
  }),
);
export type ConnectorWebhookUpdate = z.infer<
  typeof connectorWebhookUpdateSchema
>;

/**
 * `POST /:bindingId/key`: a new key of this kind, or this secret. What was
 * used before stops at once, and `none` makes a new address too.
 */
export const connectorWebhookKeyChangeSchema = lazySchema(() =>
  z.discriminatedUnion("keyKind", [
    connectorBotKeySchema.extend({ keyKind: z.literal("key") }),
    connectorBotKeySchema.extend({ keyKind: z.literal("tool"), toolSecret }),
    connectorBotKeySchema.extend({ keyKind: z.literal("none") }),
  ]),
);
export type ConnectorWebhookKeyChange = z.infer<
  typeof connectorWebhookKeyChangeSchema
>;

/**
 * `POST /:bindingId/key/reveal`. Only Traycer's key can be read back; for the
 * other kinds the caller's view is out of date, a 409 `CONNECTOR_BINDING_STALE`.
 */
export const connectorWebhookKeyRevealResponseSchema = lazySchema(() =>
  z.strictObject({ key: z.string().regex(/^whk_[A-Za-z0-9_-]{39}$/) }),
);
export const connectorWebhookKeyRevealResponseReaderSchema = lazySchema(() =>
  connectorWebhookKeyRevealResponseSchema.strip(),
);

const landedSchema = lazySchema(() =>
  z.strictObject({
    chatId: identifier,
    /** Null until the bot's computer has said which message it became. */
    messageId: identifier.nullable(),
  }),
);

/** One line of Recent requests. */
export const connectorWebhookRequestSchema = lazySchema(() =>
  z.strictObject({
    id: requestId,
    at: instant,
    /** Null when the body has none, and always for a refused one. */
    title: z.string().min(1).max(120).nullable(),
    outcome: z.enum([
      "waiting",
      "delivered",
      "paused",
      "expired",
      "repeat",
      "refused",
    ]),
    /** Set for a refused one only. */
    reason: connectorWebhookRefusalReasonSchema.nullable(),
    /** Equal refusals or repeats in a row are one line. */
    count: count.min(1),
    /** The body was longer than what is kept of it. */
    cut: z.boolean(),
    landed: landedSchema.nullable(),
    canSend: z.boolean(),
  }),
);
export type ConnectorWebhookRequest = z.infer<
  typeof connectorWebhookRequestSchema
>;
const connectorWebhookRequestReaderSchema = lazySchema(() =>
  connectorWebhookRequestSchema
    .strip()
    .extend({ landed: landedSchema.strip().nullable() }),
);

/** Last raw row consumed by a page, including rows grouped into one line. */
export const connectorWebhookRequestCursorSchema = lazySchema(() =>
  z.string().regex(/^\d{1,15}\.[A-Za-z0-9_-]{1,36}$/u),
);

/** `GET /:bindingId/requests`: up to 50 lines, newest first. */
export const connectorWebhookRequestsResponseSchema = lazySchema(() =>
  z.strictObject({
    requests: z.array(connectorWebhookRequestSchema).max(50),
    nextCursor: connectorWebhookRequestCursorSchema.optional(),
  }),
);
export const connectorWebhookRequestsResponseReaderSchema = lazySchema(() =>
  z.object({
    requests: z.array(connectorWebhookRequestReaderSchema).max(50),
    nextCursor: connectorWebhookRequestCursorSchema.optional().catch(undefined),
  }),
);

/** `POST /:bindingId/requests/:requestId/send` answers with the request after it. */
export const connectorWebhookRequestAnswerSchema = lazySchema(() =>
  z.strictObject({ request: connectorWebhookRequestSchema }),
);
export const connectorWebhookRequestAnswerReaderSchema = lazySchema(() =>
  z.object({ request: connectorWebhookRequestReaderSchema }),
);

/**
 * The 409 codes of these routes beside `CONNECTOR_BINDING_STALE`. A webhook of
 * another bot is not one of them: it answers 404, as one that does not exist.
 */
export const connectorWebhookConflictSchema = lazySchema(() =>
  z.enum([
    /** The bot holds as many triggers as it may. */
    "WEBHOOK_LIMIT_REACHED",
    /** The test request did not come back in through the public address. */
    "WEBHOOK_TEST_FAILED",
    /** What came in with the request is no longer kept. */
    "WEBHOOK_REQUEST_GONE",
  ]),
);
export type ConnectorWebhookConflict = z.infer<
  typeof connectorWebhookConflictSchema
>;
export const connectorWebhookConflictBodySchema = lazySchema(() =>
  z.object({ code: connectorWebhookConflictSchema }),
);

/** Who gets the requests: the bot, or one of its workers or threads. */
const receiver = lazySchema(() =>
  z.union([z.literal("bot"), z.strictObject({ chatId: identifier })]),
);
export type ConnectorWebhookReceiver = z.infer<typeof receiver>;

/**
 * `POST /api/connector-events/webhooks/set`, on the computer's credential. A
 * webhook added here always uses Traycer's key. `askedByUserId` is the person
 * who started the turn, or null when no person did.
 */
export const connectorWebhookSetRequestSchema = lazySchema(() =>
  z.union([
    /** Changes nothing: the answer is the list. */
    connectorBotKeySchema.extend({ list: z.literal(true) }),
    connectorBotKeySchema.extend({
      add: z.strictObject({
        bindingId,
        name: connectorWebhookNameSchema.nullable(),
        instruction: connectorWebhookInstructionSchema.nullable(),
        askedByUserId: identifier.nullable(),
        to: receiver,
      }),
    }),
    connectorBotKeySchema.extend({
      move: z.strictObject({ bindingId, to: receiver }),
    }),
  ]),
);
export type ConnectorWebhookSetRequest = z.infer<
  typeof connectorWebhookSetRequestSchema
>;

/** What a bot may know of its own webhooks: never an address or a key. */
const heldWebhookSchema = lazySchema(() =>
  z.strictObject({
    ...connectorWebhookSchema.pick({
      bindingId: true,
      name: true,
      instruction: true,
      state: true,
    }).shape,
    receiver,
  }),
);
export type ConnectorHeldWebhook = z.infer<typeof heldWebhookSchema>;
const heldWebhookReaderSchema = lazySchema(() =>
  z.object({
    ...heldWebhookSchema.shape,
    receiver: z.union([z.literal("bot"), z.object({ chatId: identifier })]),
  }),
);

/** Every answer lists the bot's webhooks as they are after the call. */
export const connectorWebhookSetResponseSchema = lazySchema(() => {
  const webhooks = z.array(heldWebhookSchema).max(1_000);
  return z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("listed"), webhooks }),
    z.strictObject({ kind: z.literal("set"), bindingId, webhooks }),
    /** A person has to press Allow first. Nothing was added. */
    z.strictObject({ kind: z.literal("needs_person"), webhooks }),
    z.strictObject({
      kind: z.literal("refused"),
      message: z.string().min(1).max(300),
      webhooks,
    }),
    z.strictObject({ kind: z.literal("unavailable"), webhooks }),
  ]);
});
export type ConnectorWebhookSetResponse = z.infer<
  typeof connectorWebhookSetResponseSchema
>;
export const connectorWebhookSetResponseReaderSchema = lazySchema(() => {
  const webhooks = z.array(heldWebhookReaderSchema).max(1_000);
  return z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("listed"), webhooks }),
    z.object({ kind: z.literal("set"), bindingId, webhooks }),
    z.object({ kind: z.literal("needs_person"), webhooks }),
    z.object({
      kind: z.literal("refused"),
      message: z.string().min(1).max(300),
      webhooks,
    }),
    z.object({ kind: z.literal("unavailable"), webhooks }),
  ]);
});

/**
 * A request as a chat draws it. The bot reads the message's own text; nothing
 * is decided from this.
 */
export const webhookRequestDrawingSchema = lazySchema(() =>
  z.object({
    bindingId,
    name: connectorWebhookNameSchema,
    title: z.string().min(1).max(120).nullable(),
    fields: z
      .array(
        z.object({
          label: z.string().min(1).max(255),
          value: z.string().max(1_024),
        }),
      )
      .max(20),
    raw: z
      .string()
      .refine(
        (value) => new TextEncoder().encode(value).byteLength <= 32_768,
        "raw exceeds 32 KiB",
      ),
    /** `raw` holds only the start of the body. */
    cut: z.boolean(),
    test: z.boolean(),
  }),
);
export type WebhookRequestDrawing = z.infer<typeof webhookRequestDrawingSchema>;

/**
 * The card a bot's tool call leaves in the chat. It is drawn from here when
 * nothing answers for the webhook itself: before it is added, after it is
 * removed, offline, and in a forked chat.
 */
export const webhookStampSchema = lazySchema(() =>
  z.object({
    kind: z.enum([
      /** The bot asks to add one, and a person answers for the first time. */
      "ask",
      "added",
      /** The card of a webhook the bot already has, shown again. */
      "shown",
      /** The bot asks to add one without a key; asked every time. */
      "no-key",
      /** The bot asks to resume one that is paused. */
      "resume",
    ]),
    bindingId,
    name: connectorWebhookNameSchema,
    instruction: connectorWebhookInstructionSchema,
    /** The chat its requests go to; null is the bot's own. */
    receiverChatId: identifier.nullable(),
    state: z.enum(["adding", "waiting", "done", "failed", "dismissed"]),
    /** One line, for a `failed` card. */
    reason: z.string().min(1).max(300).nullable(),
    /** Copied into a fork, where nobody can answer it: drawn without buttons. */
    forkedWithoutAnswer: z.literal(true).optional(),
  }),
);
export type WebhookStamp = z.infer<typeof webhookStampSchema>;

/** Fixed for good: another value would add a card's webhook a second time. */
const SECOND_WEBHOOK_NAMESPACE = "32c7b4d1-15c5-4c09-898e-70985bda0e37";

/**
 * The id a card's webhook is added under once the server has ended the card's
 * own: ending an add nobody finished ends its id for good. Derived, so every
 * press, window and computer arrives at the one webhook.
 */
export function secondWebhookBindingId(cardBindingId: string): string {
  return uuidv5(cardBindingId, SECOND_WEBHOOK_NAMESPACE);
}

/** A card's webhook in its bot's list, under the card's own id or the second. */
export function findWebhookOfCard<
  Webhook extends { readonly bindingId: string },
>(
  webhooks: ReadonlyArray<Webhook>,
  cardBindingId: string,
): Webhook | undefined {
  const under = (id: string) =>
    webhooks.find((webhook) => webhook.bindingId === id);
  return under(cardBindingId) ?? under(secondWebhookBindingId(cardBindingId));
}
