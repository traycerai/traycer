/**
 * `epic.listChatsDuringMigration@1.0`: the caller's own chats of a task on the
 * computer they work with, while the task's data is being migrated or after
 * that failed. The task gives no access to its data then, so this is the only
 * way to name chats the server does not have yet.
 *
 * It only reads: it starts no migration and stores nothing, and no migration
 * reads its answer. A computer answers for the person who has the task open
 * there now and may open it now, both checked right before the answer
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
     * stands under none, and also when the chat above it is not in the answer
     * (it is another person's, deleted, or not on this computer) or the chats
     * above it lead back to it. A worker has no `role` then either.
     */
    parentChatId: z.string().min(1).nullable(),
    /** Epoch milliseconds. */
    createdAt: z.number(),
    archived: z.boolean(),
    /**
     * `null`: not certain yet. A worker or a thread has its role only when it
     * leads to a bot of this answer: a worker through the chat it stands
     * under, a thread directly to the bot it names.
     */
    role: chatRoleDuringMigrationSchema.nullable(),
    /**
     * The person can choose what this chat becomes, with `epic.chatChoices`.
     * `false` for a chat that is archived, is a thread already, is the bot of a
     * thread, or has a role already: `role` alone does not tell that from a
     * role that is only certain to come.
     */
    canChoose: z.boolean(),
  }),
);
export type ChatDuringMigration = z.infer<typeof chatDuringMigrationSchema>;

/**
 * What a window needs to draw the list without a hole: every link names a chat
 * of the list, and every worker and thread leads to a bot of it. Since no chat
 * stands above itself, a worker does so exactly when the chat it stands under
 * has a role. One walk over the rows, however deep they stand.
 */
function refineChatsStandTogether(
  chats: readonly ChatDuringMigration[],
  ctx: z.RefinementCtx,
): void {
  const refuse = (message: string): void =>
    ctx.addIssue({ code: "custom", message });
  const byId = new Map(chats.map((chat) => [chat.chatId, chat]));
  if (byId.size !== chats.length)
    return refuse("The list names each chat id once.");
  const reachesTop = new Set<ChatDuringMigration>();
  for (const chat of chats) {
    const { role, parentChatId } = chat;
    const parent = parentChatId === null ? null : byId.get(parentChatId);
    if (parent === undefined)
      return refuse("A chat stands under a chat of the list.");
    if (role?.kind === "agent" && !parent?.role)
      return refuse("A worker stands under a chat with a role.");
    if (
      role?.kind === "thread" &&
      byId.get(role.botChatId)?.role?.kind !== "bot"
    )
      return refuse("A thread names a bot of the list.");
    const way = new Set<ChatDuringMigration>();
    let at: ChatDuringMigration | undefined = chat;
    while (at !== undefined && !reachesTop.has(at)) {
      if (way.has(at)) return refuse("No chat stands above itself.");
      way.add(at);
      at = at.parentChatId === null ? undefined : byId.get(at.parentChatId);
    }
    for (const passed of way) reachesTop.add(passed);
  }
}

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
        .superRefine(refineChatsStandTogether),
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
