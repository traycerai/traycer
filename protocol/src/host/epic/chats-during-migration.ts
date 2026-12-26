/**
 * `epic.listChatsDuringMigration@1.0`: the caller's own chats of a task on the
 * computer they work with, while the task's data is being migrated or after
 * that failed. The task gives no access to its data then, so this is the only
 * way to name chats the server does not have yet.
 *
 * It only reads: it starts no migration and stores nothing, and no migration
 * reads its answer. A computer answers for the person who has the task open
 * there now and may open it now, both checked again right before the answer
 * leaves. A team's computer always answers `none`.
 *
 * Optional and off the released floor. A client treats a computer without it,
 * and no answer, like `none`.
 */
import { z } from "zod";
import { defineRpcContract } from "@traycer/protocol/framework/index";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/**
 * What the migration will certainly make of a chat, or what the chat already
 * is. `agent` is a worker, as everywhere in `chatKindSchema`. A worker belongs
 * to the bot at the top of the chats it stands under; a thread names its bot,
 * since it can stand under another thread.
 */
const chatRoleDuringMigrationSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("bot") }),
    z.object({ kind: z.literal("agent") }),
    z.object({ kind: z.literal("thread"), botChatId: z.string().min(1) }),
  ]),
);

/** Every id is the one `epic.listCloudChats` uses for the same chat. */
const chatDuringMigrationSchema = lazySchema(() =>
  z.object({
    chatId: z.string().min(1),
    /** Empty for a chat without a name. */
    title: z.string(),
    /**
     * The chat it stands under, always one of this answer. `null` when it
     * stands under none, and also when the chat above it is not in the answer:
     * it is another person's, deleted, or not on this computer. `role` is
     * `null` too in the second case, unless the chat is a bot already.
     */
    parentChatId: z.string().min(1).nullable(),
    /** Epoch milliseconds. */
    createdAt: z.number(),
    archived: z.boolean(),
    /**
     * `null`: not certain yet. A worker or a thread has its role only when
     * every chat above it has one, and a thread also only when its bot is in
     * the answer as a bot.
     */
    role: chatRoleDuringMigrationSchema.nullable(),
  }),
);
export type ChatDuringMigration = z.infer<typeof chatDuringMigrationSchema>;

export const listChatsDuringMigrationRequestSchema = lazySchema(() =>
  z.object({ epicId: z.string().min(1) }),
);
export type ListChatsDuringMigrationRequest = z.infer<
  typeof listChatsDuringMigrationRequestSchema
>;

export const listChatsDuringMigrationResponseSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("chats"),
      epicId: z.string().min(1),
      /** Whose chats these are: the person who asked. */
      ownerUserId: z.string().min(1),
      /**
       * Every chat of theirs on this computer that is not deleted and was not
       * moved to another one, archived ones too. Never a part of the list: a
       * computer that cannot read all of it answers `none`.
       */
      chats: z
        .array(chatDuringMigrationSchema)
        .refine(
          (chats) =>
            new Set(chats.map((chat) => chat.chatId)).size === chats.length,
          { message: "The list names each chat id once." },
        ),
    }),
    z.object({
      kind: z.literal("none"),
      /** For logs. A client acts the same on every reason. */
      reason: z.string().min(1),
    }),
  ]),
);
export type ListChatsDuringMigrationResponse = z.infer<
  typeof listChatsDuringMigrationResponseSchema
>;

export const epicListChatsDuringMigrationV10 = defineRpcContract({
  method: "epic.listChatsDuringMigration",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: listChatsDuringMigrationRequestSchema,
  responseSchema: listChatsDuringMigrationResponseSchema,
});
