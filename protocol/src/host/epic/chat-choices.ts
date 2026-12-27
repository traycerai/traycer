/**
 * `epic.chatChoices@1.0`: what a person wants their chats to become once their
 * task's migration is over. The task does not open while its data moves, so
 * `epic.changeChatRole` cannot run then. The computer they work with keeps one
 * list of choices for this person and this task, and makes them at the end.
 * Every answer is that list as it is now. Optional and off the released floor:
 * a computer has it only when it can make every kind of change, and a client
 * offers no choice on one without it.
 *
 * 1. A `save` sends the whole list as it shall be. To take a choice back is to
 *    leave it out. To undo a save is to send the list as it is now, with only
 *    the chats of that save as they were before it.
 * 2. It is kept only while `open`, and only with the `mark` of the list as it
 *    is now. Every change of the list or of `open` gives a new mark, and none
 *    comes back. So a save that got no answer can be sent again as it is. It is
 *    in effect when the list in the answer has it.
 * 3. It is kept whole or not at all. If not, nothing changes, and `refused`
 *    names the chats in the way. A chat goes only to one that is certainly a
 *    bot, a thread right under it. A choice that is in the list already, with
 *    the same place and `threadsTold`, is not judged again: if it has become
 *    impossible, it is refused at the end. But no chat of the whole list goes
 *    to one that is in the list itself: that is `not-a-bot`, for the chat that
 *    would go there.
 * 4. `open` ends for good when the data has moved. Then each choice is one
 *    ordinary change, a chat before the one it stands under. The list is in
 *    that order then, so undoing starts at its end.
 * 5. An ordinary change of a chat, or the undo of one, always wins: its choice
 *    leaves the list, made or not.
 * 6. A client has one request for a task on its way at a time, so that no older
 *    list replaces a newer one. It never turns a save that was not kept into
 *    an ordinary change by itself: somebody may have moved the chat since.
 *
 * Closed in 1.0: the kinds of answer, the statuses of a choice, and the kinds
 * of place and of connection. A new one needs a new major version. A refusal's
 * `reason`, a connection's `provider` and the `reason` of `none` are open text.
 */
import { z } from "zod";
import { defineRpcContract } from "@traycer/protocol/framework/index";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  changeChatRoleResponseSchema,
  chatRolePlaceSchema,
} from "@traycer/protocol/host/epic/chat-role-change";

/** The most choices one list holds. */
export const CHAT_CHOICES_MAX = 100;

function namesEachChatOnce(
  rows: ReadonlyArray<{ readonly chatId: string }>,
): boolean {
  return new Set(rows.map((row) => row.chatId)).size === rows.length;
}
const REPEATED_CHAT = { message: "Each chat id is named once." };

/**
 * Stands for the list and `open` as they are, for this person and this very
 * task, not a later one under its id. Only the computer that made it reads it.
 */
const markSchema = lazySchema(() => z.string().min(1).max(256));

const choiceShape = {
  /** The id `epic.listChatsDuringMigration` uses for the chat. */
  chatId: lazySchema(() => z.string().min(1)),
  place: chatRolePlaceSchema,
  /**
   * Whether the person was told that the chat's threads become bots of their
   * own and its archived threads archived bots. True only when both were said:
   * a thread can be archived, or brought back, before the end.
   */
  threadsTold: lazySchema(() => z.boolean()),
};

export const chatChoicesRequestSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("read"), epicId: z.string().min(1) }),
    z.object({
      kind: z.literal("save"),
      epicId: z.string().min(1),
      mark: markSchema,
      choices: z
        .array(z.object(choiceShape))
        .max(CHAT_CHOICES_MAX)
        .refine(namesEachChatOnce, REPEATED_CHAT),
    }),
  ]),
);
export type ChatChoicesRequest = z.infer<typeof chatChoicesRequestSchema>;

/**
 * As in `epic.changeChatRole`, with one more reason, `needs-confirmation`: at
 * the end this bot has threads that would become bots, and `threadsTold` was
 * false. An ordinary change asks with the numbers.
 */
const refusalSchema = lazySchema(() =>
  changeChatRoleResponseSchema.shape.stopped.unwrap(),
);

/**
 * One choice, and what became of it:
 *
 * - `waiting`: not made yet. The computer still makes it.
 * - `changed`: made. `undo` is what `epic.changeChatRole` takes to undo it,
 *   `null` when it cannot be undone.
 * - `already-there`: the migration gave the chat this place anyway.
 * - `refused`: it will not be made.
 */
const chatChoiceSchema = lazySchema(() =>
  z.discriminatedUnion("status", [
    z.object({
      ...choiceShape,
      status: z.enum(["waiting", "already-there"]),
    }),
    z.object({
      ...choiceShape,
      status: z.literal("changed"),
      undo: changeChatRoleResponseSchema.shape.undo,
    }),
    refusalSchema.extend({ ...choiceShape, status: z.literal("refused") }),
  ]),
);
export type ChatChoice = z.infer<typeof chatChoiceSchema>;

/** The transport hands on an answer of the same version without a check. */
export const chatChoicesResponseSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("choices"),
      mark: markSchema,
      /** A list can still be saved. */
      open: z.boolean(),
      choices: z
        .array(chatChoiceSchema)
        .max(CHAT_CHOICES_MAX)
        .refine(namesEachChatOnce, REPEATED_CHAT),
      /**
       * Why this `save` was not kept, chat by chat. Empty for a `read`, for one
       * that was kept, and for one that came too late or with an old `mark`.
       */
      refused: z
        .array(refusalSchema.extend({ chatId: z.string().min(1) }))
        .max(CHAT_CHOICES_MAX)
        .refine(namesEachChatOnce, REPEATED_CHAT),
    }),
    z.object({
      kind: z.literal("none"),
      /**
       * Why this computer has no list to show: it keeps none for this task, or
       * the person may not use it here now. For logs.
       */
      reason: z.string().min(1),
    }),
  ]),
);
export type ChatChoicesResponse = z.infer<typeof chatChoicesResponseSchema>;

export const epicChatChoicesV10 = defineRpcContract({
  method: "epic.chatChoices",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: chatChoicesRequestSchema,
  responseSchema: chatChoicesResponseSchema,
});
