/**
 * Changing what a chat is, and which bot it belongs to:
 * `epic.previewChatRoleChange@1.0` asks and writes nothing,
 * `epic.changeChatRole@1.0` changes or undoes.
 *
 * Both go to the computer that owns the chats, so every chat of one request
 * is on one computer. Both are optional and off the released floor, and a host
 * may state one without the other. A client offers a change only to a host
 * that states both and lists that very change as `supported`, and checks both
 * names again as it sends.
 *
 * A worker is `agent` here, as everywhere in {@link chatKindSchema}.
 */
import { z } from "zod";
import { defineRpcContract } from "@traycer/protocol/framework/index";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { chatKindSchema } from "@traycer/protocol/host/bot/schemas";

/** The most chats one request may name. A host may take fewer: `maxChats`. */
export const CHAT_ROLE_CHANGE_MAX_CHATS = 200;

/**
 * Why a chat, or a whole request, was refused. On the wire a reason is plain
 * text: a host may send one that is not here, and a reader shows it as a
 * refusal without a cause.
 */
export const CHAT_ROLE_CHANGE_REASONS = [
  /** The caller may not change this chat, or this host holds no such chat. */
  "not-allowed",
  /** It is working, a question in it waits, or messages are queued. */
  "busy",
  /** The chat belongs to another computer. */
  "on-another-computer",
  /** A channel or a trigger uses the bot; `connections` names them. */
  "connected",
  /** The host could not find out whether something uses the bot. */
  "connections-not-checked",
  /** It holds a conversation from another service; `connections` names it. */
  "outside-conversation",
  /** The chat, or one under it, has no role yet. */
  "not-updated",
  /** The task's chats are being given their roles now. */
  "update-running",
  "bot-archived",
  "bot-deleted",
  "bot-on-another-computer",
  /** The chosen chat is a worker or a thread. */
  "not-a-bot",
  /**
   * The chosen bot is the chat itself or stands below it: no chat may become
   * its own parent, directly or through others.
   */
  "under-itself",
  /** The assistant's task keeps its chats as they are. */
  "assistant",
  /** The mark no longer fits, or a chat was changed after the change to undo. */
  "changed-since-asked",
  /** One picked chat's change would also write another, or the chosen bot. */
  "picked-together",
  /** More chats, picked or written along with them, than this host takes. */
  "too-many",
  /** A thread can become a bot, or a worker or thread of its own bot only. */
  "thread-stays-in-bot",
  /** This host cannot make this change. */
  "unsupported",
  /** The undo is too old, already used, or was lost in a restart. */
  "undo-over",
] as const;
export type ChatRoleChangeReason = (typeof CHAT_ROLE_CHANGE_REASONS)[number];

/** What a chat should become. `botChatId` is the bot it goes to. */
export const chatRolePlaceSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("bot") }),
    z.object({ kind: z.literal("agent"), botChatId: z.string().min(1) }),
    z.object({ kind: z.literal("thread"), botChatId: z.string().min(1) }),
  ]),
);
export type ChatRolePlace = z.infer<typeof chatRolePlaceSchema>;

const pickedChatsShape = {
  epicId: lazySchema(() => z.string().min(1)),
  /** Judged by how things stood before the request: the order never matters. */
  chatIds: lazySchema(() =>
    z
      .array(z.string().min(1))
      .min(1)
      .max(CHAT_ROLE_CHANGE_MAX_CHATS)
      .refine((ids) => new Set(ids).size === ids.length, {
        message: "A role change names each chat id once.",
      }),
  ),
  place: chatRolePlaceSchema,
};

/**
 * Stands for all an answer was based on: the caller, the host, this very task
 * (not a later one under its id), the place asked for, and each picked chat,
 * the chosen bot and every chat the change would write, with its owner and the
 * revision of its place. Not the place itself: a chat that left and came back
 * no longer fits. Only the host that made it reads it.
 */
const markSchema = lazySchema(() => z.string().min(1).max(256));
const undoIdSchema = lazySchema(() => z.string().min(1).max(256));

const refusalShape = {
  /** One of {@link CHAT_ROLE_CHANGE_REASONS}, or one from a newer host. */
  reason: lazySchema(() => z.string().min(1)),
  /** What is in the way, for the reasons that name it. Empty for the others. */
  connections: lazySchema(() =>
    z.array(
      z.object({
        /** A connector provider id, as text: a newer host may know more. */
        provider: z.string().min(1),
        kind: z.enum(["channel", "trigger", "conversation"]),
      }),
    ),
  ),
};

/**
 * Why nothing of the request can be, or was, written: a connection on any
 * picked chat (looked for on all of them before the first write, a busy one
 * included), chats picked together, chats of several computers, too many, or a
 * cause that is no single chat's. `null` when each chat was judged for itself.
 */
const stoppedSchema = lazySchema(() => z.object(refusalShape).nullable());

/**
 * - `supported`: which changes this computer can make. It holds for one
 *   connection: a client asks again after each reconnect.
 * - `change`: what one change would do.
 */
export const previewChatRoleChangeRequestSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("supported") }),
    z.object({ kind: z.literal("change"), ...pickedChatsShape }),
  ]),
);
export type PreviewChatRoleChangeRequest = z.infer<
  typeof previewChatRoleChangeRequestSchema
>;

/** Answers with the `kind` that was asked. */
export const previewChatRoleChangeResponseSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("supported"),
      /** From `agent` to `agent` is a worker going to another bot. */
      changes: z.array(z.object({ from: chatKindSchema, to: chatKindSchema })),
      undo: z.boolean(),
    }),
    z.object({
      kind: z.literal("change"),
      /** What `epic.changeChatRole` must send back; `null` when stopped. */
      mark: markSchema.nullable(),
      /** The most chats this host takes in one request. */
      maxChats: z.number().int().positive().max(CHAT_ROLE_CHANGE_MAX_CHATS),
      stopped: stoppedSchema,
      /** One entry per picked chat. */
      chats: z.array(
        z.discriminatedUnion("status", [
          z.object({
            chatId: z.string().min(1),
            status: z.literal("can-change"),
            /**
             * Workers under it at any depth that are not archived, as the list
             * counts them. Archived ones go along uncounted.
             */
            workers: z.number().int().nonnegative(),
            /**
             * Threads right under a bot that stops being one, archived ones
             * included: each becomes a bot and keeps the threads under it.
             */
            threadsToBots: z.number().int().nonnegative(),
            /**
             * Threads right under a thread, archived ones included, which stay
             * threads: with it, or right under their bot when it becomes a
             * worker.
             */
            threadsKept: z.number().int().nonnegative(),
          }),
          z.object({
            chatId: z.string().min(1),
            status: z.literal("already-there"),
          }),
          z.object({
            chatId: z.string().min(1),
            status: z.literal("refused"),
            ...refusalShape,
          }),
        ]),
      ),
    }),
  ]),
);
export type PreviewChatRoleChangeResponse = z.infer<
  typeof previewChatRoleChangeResponseSchema
>;

/**
 * `requestId` is made once per press and sent again unchanged when the answer
 * was lost. The host keeps each request's results through a restart: it
 * answers an id it knows with them and writes only what that request had left
 * to do, and refuses the id with any other content. It settles an earlier
 * request whose result it does not know before it takes a new id for the same
 * chats.
 *
 * An `undo` is refused as a whole once any chat its change wrote was changed
 * again, even back to the same place. A successful one uses the undo id up.
 */
export const changeChatRoleRequestSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("change"),
      ...pickedChatsShape,
      requestId: z.uuid(),
      mark: markSchema,
    }),
    z.object({
      kind: z.literal("undo"),
      epicId: z.string().min(1),
      requestId: z.uuid(),
      undoId: undoIdSchema,
    }),
  ]),
);
export type ChangeChatRoleRequest = z.infer<typeof changeChatRoleRequestSchema>;

/**
 * One chat's result:
 *
 * - `changed`: done, and stored on that computer.
 * - `already-there`: nothing to do. Ends no approvals and earns no undo.
 * - `refused`: nothing was written for this chat.
 * - `not-tried`: another chat stopped the whole request.
 * - `not-known`: the host cannot say whether it was stored. The reader shows
 *   where the chat is now.
 */
const chatRoleChangeResultSchema = lazySchema(() =>
  z.discriminatedUnion("status", [
    z.object({ chatId: z.string().min(1), status: z.literal("changed") }),
    z.object({ chatId: z.string().min(1), status: z.literal("already-there") }),
    z.object({
      chatId: z.string().min(1),
      status: z.literal("refused"),
      ...refusalShape,
    }),
    z.object({ chatId: z.string().min(1), status: z.literal("not-tried") }),
    z.object({ chatId: z.string().min(1), status: z.literal("not-known") }),
  ]),
);

export const changeChatRoleResponseSchema = lazySchema(() =>
  z.object({
    stopped: stoppedSchema,
    /**
     * One per chat of the request, also when it was stopped. For an undo, one
     * per chat it covers: none when the host no longer knows the undo. A
     * reader takes a chat that is missing here as `not-known`.
     */
    results: z.array(chatRoleChangeResultSchema),
    /**
     * Takes back all that `changed` here, until `until` (epoch milliseconds).
     * `null` when nothing changed, this was an undo, or the host has no undo.
     */
    undo: z
      .object({ undoId: undoIdSchema, until: z.number().int().nonnegative() })
      .nullable(),
  }),
);
export type ChangeChatRoleResponse = z.infer<
  typeof changeChatRoleResponseSchema
>;

export const epicPreviewChatRoleChangeV10 = defineRpcContract({
  method: "epic.previewChatRoleChange",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: previewChatRoleChangeRequestSchema,
  responseSchema: previewChatRoleChangeResponseSchema,
});

export const epicChangeChatRoleV10 = defineRpcContract({
  method: "epic.changeChatRole",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: changeChatRoleRequestSchema,
  responseSchema: changeChatRoleResponseSchema,
});
