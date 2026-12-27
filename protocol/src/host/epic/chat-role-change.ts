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
  /**
   * The caller may not change this chat or give chats to that bot, or this
   * host holds no such chat.
   */
  "not-allowed",
  /** It is working, a question in it waits, or messages are queued. */
  "busy",
  /** The chat belongs to another computer. Stops the whole request. */
  "on-another-computer",
  /**
   * A channel or a trigger uses the bot; `connections` names them. Stops the
   * whole request.
   */
  "connected",
  /** The host could not find out whether something uses the bot. Refused alone. */
  "connections-not-checked",
  /** It holds a conversation from another service; `connections` names it. */
  "outside-conversation",
  /**
   * The chat, one that would change with it, the chosen bot or the parent
   * thread has no role yet.
   */
  "not-updated",
  /** The task's chats are being given their roles now. */
  "update-running",
  "bot-archived",
  "bot-deleted",
  "bot-on-another-computer",
  /**
   * The chosen bot is a worker or a thread, or the parent named for a thread
   * is neither that bot nor a thread of it.
   */
  "not-a-bot",
  /**
   * The chosen bot or parent thread stands below a picked chat: no chat may
   * become its own parent, directly or through others. Stops the whole
   * request.
   */
  "under-itself",
  /** The assistant's task keeps its chats as they are. */
  "assistant",
  /**
   * The mark no longer fits, the host can no longer vouch for it, or a chat
   * was changed after the change to undo.
   */
  "changed-since-asked",
  /**
   * The chosen bot or parent thread is itself picked, or one picked chat's
   * change would also write another picked chat. Stops the whole request.
   */
  "picked-together",
  /**
   * More chats, picked or written along with them, than this host takes. Stops
   * the whole request.
   */
  "too-many",
  /**
   * A thread can become a bot, a worker of its own bot, or a thread elsewhere
   * in its own bot: right under the bot or under another thread of it.
   */
  "thread-stays-in-bot",
  /** This host cannot make this change. */
  "unsupported",
  /** The undo is too old, already used, or was lost in a restart. */
  "undo-over",
] as const;
export type ChatRoleChangeReason = (typeof CHAT_ROLE_CHANGE_REASONS)[number];

/**
 * What a chat should become. `botChatId` is the bot it goes to. A thread also
 * names `parentChatId`, the chat it sits directly under: the bot itself, so
 * equal to `botChatId`, or a thread of that bot.
 */
export const chatRolePlaceSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("bot") }),
    z.object({ kind: z.literal("agent"), botChatId: z.string().min(1) }),
    z.object({
      kind: z.literal("thread"),
      botChatId: z.string().min(1),
      parentChatId: z.string().min(1),
    }),
  ]),
);
export type ChatRolePlace = z.infer<typeof chatRolePlaceSchema>;

function namesEachChatOnce(
  rows: ReadonlyArray<{ readonly chatId: string }>,
): boolean {
  return new Set(rows.map((row) => row.chatId)).size === rows.length;
}
const REPEATED_CHAT = {
  message: "A role change answer names each chat id once.",
};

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
 * Stands for all an answer was based on: the person who asked, the host, this
 * very task (not a later one under its id), the place asked for, and each
 * picked chat, the chosen bot, the parent thread and every chat the change
 * would write, with its owner and the revision of its place. Not the place
 * itself: a chat that left and came back no longer fits. What the request
 * itself has written does not count against it. Only the host that made it
 * reads it.
 */
const markSchema = lazySchema(() => z.string().min(1).max(256));

/**
 * Stands for one change that is stored: the person who made it, the host, this
 * very task, the place asked for, and every chat it wrote, with its owner, the
 * place it had and the revision of the place it got. Good only for that
 * person, on any of their devices, and only while each of those revisions
 * still stands. What an undo itself put back does not count against it.
 */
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
 * Why nothing of the request can be, or was, written, whatever the order its
 * chats are in. A connection, a circle, chats picked together, chats of
 * several computers and too many stop it, and so does a cause that is no
 * single chat's, such as an archived bot. All of it is looked for, on a busy
 * chat too, before the first write. A chat the stop is about is `refused` with
 * the reason; a cause that is no single chat's refuses them all.
 *
 * `null` when each chat was judged for itself: in a change, a busy one, or one
 * that got a connection after the first write, is refused alone.
 */
const stoppedSchema = lazySchema(() => z.object(refusalShape).nullable());

const chatCountSchema = lazySchema(() => z.number().int().nonnegative());

/** What changes along with one chat. Zero where it does not apply. */
const alongShape = {
  /**
   * Workers under it at any depth that are not archived, as the list counts
   * them. Archived ones go along uncounted.
   */
  workers: chatCountSchema,
  /**
   * Threads right under a bot that stops being one, without the archived ones:
   * each becomes a bot of its own and keeps the threads under it.
   */
  threadsToBots: chatCountSchema,
  /** The archived ones among those threads: each becomes an archived bot. */
  archivedThreadsToBots: chatCountSchema,
  /**
   * Threads right under a thread that becomes a worker: they stay threads and
   * move up, right under their bot. Archived ones move uncounted. Zero for a
   * thread that becomes a bot, which keeps its threads.
   */
  threadsMovedUp: chatCountSchema,
};

/**
 * - `supported`: which changes this computer can make in this task. It holds
 *   for one connection: a client asks again after each reconnect, and drops an
 *   answer that belongs to the connection before.
 * - `change`: what one change would do.
 */
export const previewChatRoleChangeRequestSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("supported"), epicId: z.string().min(1) }),
    z.object({ kind: z.literal("change"), ...pickedChatsShape }),
  ]),
);
export type PreviewChatRoleChangeRequest = z.infer<
  typeof previewChatRoleChangeRequestSchema
>;

/** Answers with the `kind` that was asked. {@link roleChangePreviewFor} reads it. */
export const previewChatRoleChangeResponseSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("supported"),
      /**
       * The two roles say it all: `agent` to `agent` is a worker going to
       * another bot, a `bot` or an `agent` can become a thread of any bot, and
       * a `thread` can become a worker or a thread of its own bot only. A
       * change to `thread` holds for every parent: the bot or a thread of it.
       */
      changes: z.array(z.object({ from: chatKindSchema, to: chatKindSchema })),
      undo: z.boolean(),
    }),
    z
      .object({
        kind: z.literal("change"),
        epicId: z.string().min(1),
        /** What `epic.changeChatRole` must send back; `null` when stopped. */
        mark: markSchema.nullable(),
        /** The most chats this host takes in one request. */
        maxChats: z.number().int().positive().max(CHAT_ROLE_CHANGE_MAX_CHATS),
        stopped: stoppedSchema,
        /** One entry per picked chat, judged for itself also when stopped. */
        chats: z
          .array(
            z.discriminatedUnion("status", [
              z.object({
                chatId: z.string().min(1),
                status: z.literal("can-change"),
                ...alongShape,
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
          )
          .max(CHAT_ROLE_CHANGE_MAX_CHATS)
          .refine(namesEachChatOnce, REPEATED_CHAT),
      })
      .refine(
        (answer) => (answer.mark === null) === (answer.stopped !== null),
        {
          message: "A preview has a mark exactly when it is not stopped.",
        },
      ),
  ]),
);
export type PreviewChatRoleChangeResponse = z.infer<
  typeof previewChatRoleChangeResponseSchema
>;

/**
 * `requestId` is made once per press and sent again unchanged until its answer
 * arrives; only then may a client make a new one for the same chats. A host
 * need not keep every request's results through a restart. When a request is
 * sent again, a chat it already changed answers `changed` again. Anything else
 * is judged again against the chats' places now, and is refused with
 * `changed-since-asked` when the host can no longer vouch for the `mark`.
 *
 * An `undo` puts back the places its change wrote, not approvals that ended or
 * sharing that became narrower. It is stopped as a whole once what its undo id
 * stands for no longer holds, and while any of its chats is busy; after the
 * latter it can be tried again. The id is used up when everything is back: the
 * same request id answers `changed` again, a new one gets `undo-over`. An undo
 * the host lost in a restart gets `undo-over` too.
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
 * - `not-tried`: another chat stopped the whole request: only with `stopped`.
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

export type ChatRoleChangeResult = z.infer<typeof chatRoleChangeResultSchema>;

/** {@link roleChangeResultsFor} reads it. */
export const changeChatRoleResponseSchema = lazySchema(() =>
  z
    .object({
      stopped: stoppedSchema,
      /**
       * One per chat of the request, also when it was stopped. For an undo,
       * one per chat its change wrote, so also for those that went along: none
       * when the host no longer knows the undo.
       */
      results: z
        .array(chatRoleChangeResultSchema)
        .max(CHAT_ROLE_CHANGE_MAX_CHATS)
        .refine(namesEachChatOnce, REPEATED_CHAT),
      /**
       * Takes back all that `changed` here, until `until` (epoch
       * milliseconds). `null` when nothing is known to be changed, this was an
       * undo, or the host has no undo for it, such as after a restart.
       */
      undo: z
        .object({ undoId: undoIdSchema, until: z.number().int().nonnegative() })
        .nullable(),
    })
    .superRefine((answer, context) => {
      const has = (status: string) =>
        answer.results.some((result) => result.status === status);
      if (answer.stopped !== null && has("changed"))
        context.addIssue({
          code: "custom",
          message: "A stopped request changed nothing.",
        });
      if (answer.stopped === null && has("not-tried"))
        context.addIssue({
          code: "custom",
          message: "A chat is left untried only when the request is stopped.",
        });
      if (answer.undo !== null && !has("changed"))
        context.addIssue({
          code: "custom",
          message: "An undo needs a change to take back.",
        });
    }),
);
export type ChangeChatRoleResponse = z.infer<
  typeof changeChatRoleResponseSchema
>;

/**
 * The answer to a `change` preview, as a caller may use it: for the task and
 * exactly the chats of its request. `null` otherwise, which the caller treats
 * as a failed read. The schema alone cannot check this, since it does not see
 * the request.
 */
export function roleChangePreviewFor(
  request: Extract<PreviewChatRoleChangeRequest, { kind: "change" }>,
  answer: PreviewChatRoleChangeResponse,
): Extract<PreviewChatRoleChangeResponse, { kind: "change" }> | null {
  if (answer.kind !== "change" || answer.epicId !== request.epicId) return null;
  const named = new Set(answer.chats.map((chat) => chat.chatId));
  return named.size === request.chatIds.length &&
    request.chatIds.every((id) => named.has(id))
    ? answer
    : null;
}

/**
 * One result per chat of `chatIds`, in their order: the chats of the change,
 * or for an undo the ones its change had `changed`. A chat the answer leaves
 * out is `not-known`, or `not-tried` when the request was stopped and so wrote
 * nothing.
 *
 * A change's answer that names any other chat is no answer to that request:
 * all are `not-known`. An undo's answer also names the chats that went along
 * with its change. A preview only counts those, so a caller cannot list them:
 * their results follow the ones of `chatIds`.
 */
export function roleChangeResultsFor(
  chatIds: readonly string[],
  answer: ChangeChatRoleResponse,
  kind: ChangeChatRoleRequest["kind"],
): readonly ChatRoleChangeResult[] {
  const byId = new Map(answer.results.map((row) => [row.chatId, row]));
  const others = answer.results.filter((row) => !chatIds.includes(row.chatId));
  if (kind === "change" && others.length > 0)
    return chatIds.map((chatId) => ({ chatId, status: "not-known" }));
  const asked = chatIds.map(
    (chatId): ChatRoleChangeResult =>
      byId.get(chatId) ?? {
        chatId,
        status: answer.stopped === null ? "not-known" : "not-tried",
      },
  );
  return [...asked, ...others];
}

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
