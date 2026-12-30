import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { chatRecordOwnerEpochSchema } from "@traycer/protocol/host/epic/chat-records";
import { worktreeIntentSchema } from "@traycer/protocol/host/worktree-schemas";

const textFrameFields = {
  hasBinaryPayload: lazySchema(() => z.literal(false)),
} as const;

/**
 * Who serves a chat right now, as the server publishes it.
 *
 * - `live` - the chat's owner host is awake, holds the chat's authority and
 *   has hydrated it and taken its local writer lease: it serves the chat, live
 *   turn included. The server knows of a sandbox whether it is awake, and not
 *   of a computer: a computer's chat is `live` as long as the computer holds
 *   the chat's records, also while it is switched off.
 * - `catching-up` - a host is awake for the chat or has just left it, but the
 *   chat is not yet served live and the pool's copy may be behind:
 *   {@link CHAT_CATCHING_UP_REASONS} says which. The pool serves what it has,
 *   and the app says the chat is catching up instead of showing a plain
 *   at-rest page.
 * - `at-rest` - no host serves the chat; the pool's index is built from the
 *   chat's current head and the pool serves it.
 */
export const CHAT_SERVING_STATES = ["live", "catching-up", "at-rest"] as const;
export type ChatServingState = (typeof CHAT_SERVING_STATES)[number];

/**
 * - `transfer` - the chat's authority was moved to a new host that is still
 *   hydrating it from the published parts or taking its lease.
 * - `final-publication` - the owner host is leaving (suspending, stopping or
 *   removed) and its final publication is not yet confirmed.
 * - `indexing` - no host serves the chat and the pool's index has not yet
 *   been built from the chat's current head.
 */
export const CHAT_CATCHING_UP_REASONS = [
  "transfer",
  "final-publication",
  "indexing",
] as const;
export type ChatCatchingUpReason = (typeof CHAT_CATCHING_UP_REASONS)[number];

export const chatServingSchema = lazySchema(() =>
  z.object({
    /**
     * The chat's current owner host (the server's authority record). A tab
     * bound to any other host reads the chat as at rest.
     */
    ownerHostId: z.string().min(1),
    state: z.enum(CHAT_SERVING_STATES),
    /** Set exactly when `state` is `catching-up`. */
    catchingUp: z.enum(CHAT_CATCHING_UP_REASONS).nullable(),
  }),
);
export type ChatServing = z.infer<typeof chatServingSchema>;

export const chatServingSubscribeOpenRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    chatId: z.string().min(1),
  }),
);
export type ChatServingSubscribeOpenRequest = z.infer<
  typeof chatServingSubscribeOpenRequestSchema
>;

/**
 * SNAPSHOT-ONLY: every frame is the chat's whole serving state, so a dropped
 * or repeated frame costs nothing. The first frame follows the open; later
 * ones only when the state changed.
 */
export const chatServingSubscribeServerFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("serving"),
    ...textFrameFields,
    serving: chatServingSchema,
  }),
);
export type ChatServingSubscribeServerFrame = z.infer<
  typeof chatServingSubscribeServerFrameSchema
>;

/** `refresh` asks the server to re-read the state now. */
export const chatServingSubscribeClientFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("refresh"),
    ...textFrameFields,
  }),
);
export type ChatServingSubscribeClientFrame = z.infer<
  typeof chatServingSubscribeClientFrameSchema
>;

/**
 * `chat.continueHere`: move a chat to THIS host, keeping the chat id. The host
 * asks the chat's current host to hand it over (`chat.give`) and, when that
 * host does not answer or has nothing to give, asks the server to move the
 * chat's authority to it. It then hydrates the chat from its published parts
 * and takes its writer lease; the witness turns `live` for this host once all
 * of it is done.
 *
 * `operationId` names one move and is sent once: mint a new id for every
 * request. When no answer came, look where the chat is and, if it should still
 * move, send a new request under a new id.
 *
 * The app's sign-in layer may repeat a request right after renewing a
 * credential; while the move is still the chat's latest, that repeat is
 * answered as the same move.
 */
export const chatContinueHereRequestSchemaV12 = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    chatId: z.string().min(1),
    operationId: z.string().uuid(),
    force: z.boolean(),
  }),
);
export const chatContinueHereRequestSchema = lazySchema(() =>
  chatContinueHereRequestSchemaV12.extend({
    // Target paths only. Omission lets the host resolve the workspace. An
    // empty list runs without a folder for this stay, even on a return visit.
    worktreeIntent: worktreeIntentSchema.optional(),
  }),
);
export type ChatContinueHereRequest = z.infer<
  typeof chatContinueHereRequestSchema
>;

/**
 * Why a continue was refused.
 *
 * - `source-live` - the chat's record states no kind and its current host still
 *   exists: the chat stays there until that host has stated one.
 * - `other-environment` - this host cannot take the chat over: it is not in
 *   the environment that owns the chat, or the chat is of an unsupported kind,
 *   is quarantined or has changed since the move began. Clone instead.
 * - `already-moved` - the chat is on `ownerHostId`: another move took it there,
 *   or it is this host and there was nothing to move.
 * - `never-published` - the chat's host never published it, so there is
 *   nothing to continue from.
 */
export const CHAT_CONTINUE_REFUSALS = [
  "source-live",
  "other-environment",
  "already-moved",
  "never-published",
] as const;
export type ChatContinueRefusal = (typeof CHAT_CONTINUE_REFUSALS)[number];

/** The chat's stay on `ownerHostId`, as its record rows state it. */
const chatStayFields = {
  /**
   * The number of the stay: the same `owner_epoch` a chat record row carries
   * as `ownerEpoch` ({@link chatRecordOwnerEpochSchema}). Every move raises it
   * by one.
   */
  ownerEpoch: chatRecordOwnerEpochSchema,
  /**
   * The row's owner key: a person, or the environment that owns a team
   * computer's chat.
   */
  ownerUserId: lazySchema(() => z.string().min(1)),
} as const;

export const chatContinueHereResponseSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      /**
       * `accepted` - this host is taking the chat over: the server moved it
       * here and this host is catching up (hydrating, taking the lease), or the
       * chat's current host was asked to hand it over and the move may still
       * fail; `ready` - this host serves the chat live.
       */
      kind: z.enum(["accepted", "ready"]),
      operationId: z.string().uuid(),
      /** This host. */
      ownerHostId: z.string().min(1),
      /**
       * The stay this move starts here. While the move has not landed, the
       * number is the one it lands at if it does: a move is accepted only from
       * the number before it, so it lands at this one or not at all.
       */
      ...chatStayFields,
    }),
    z.discriminatedUnion("reason", [
      z.object({
        kind: z.literal("refused"),
        reason: z.literal("already-moved"),
        /** The chat's current owner host. */
        ownerHostId: z.string().min(1),
        ...chatStayFields,
      }),
      z.object({
        kind: z.literal("refused"),
        reason: z.enum(CHAT_CONTINUE_REFUSALS).exclude(["already-moved"]),
        /** The chat's current owner host, when the server named one. */
        ownerHostId: z.string().min(1).nullable(),
      }),
    ]),
  ]),
);
export type ChatContinueHereResponse = z.infer<
  typeof chatContinueHereResponseSchema
>;

export const chatGiveRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    chatId: z.string().min(1),
    operationId: z.string().uuid(),
    toHostId: z.string().min(1),
    expectedOwnerEpoch: z
      .number()
      .int()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER),
  }),
);
export type ChatGiveRequest = z.infer<typeof chatGiveRequestSchema>;

export const chatGiveResponseSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.enum(["giving", "given", "abandoned"]) }),
    z.object({
      kind: z.literal("refused"),
      reason: z.enum(["not-owner", "another-give", "unsupported"]),
    }),
  ]),
);
export type ChatGiveResponse = z.infer<typeof chatGiveResponseSchema>;
