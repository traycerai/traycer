/**
 * `epic.chatChoices@1.0`: what a person wants their old chats to become, chosen
 * while the task's data moves. Such a chat has no role yet, so the choice is
 * its first one, and no chat is changed for it. The computer they work with
 * keeps one list of choices for this person and this task. Every answer is that
 * list as it is now. Optional and off the released floor: a computer has it
 * only when it can give every role a person may choose, and a client offers no
 * choice on one without it.
 *
 * 1. A `save` sends the whole list as it shall be. To take a choice back is to
 *    leave it out. To undo a save is to send the list as it is now, with only
 *    the chats of that save as they were before it.
 * 2. It is kept only while `open`, and only with the `mark` of the list as it
 *    is now. Every change of the list or of `open` gives a new mark, and none
 *    comes back. So a save that got no answer can be sent again as it is. It is
 *    in effect when the list in the answer has it.
 * 3. It is kept whole or not at all. If one of its choices is in the way,
 *    nothing changes, not even the `mark`, and `refused` names every such chat,
 *    at least one. A chat goes only to one that is a bot in the end: for
 *    certain, or because the same list makes it one. A thread stands right
 *    under its bot. A worker stays where it stands if that already leads to
 *    this bot, over chats without a choice of their own in the list. Else it
 *    stands right under the bot. Whether a chat whose role is not certain yet
 *    counts on that way is up to the computer. Since one choice can depend on
 *    another, the whole list is looked at each time: a save can also be refused
 *    for a choice that an earlier one had.
 * 4. `open` ends for good when this computer starts to give the task's chats
 *    their roles. It never waits for a choice. A chat with a choice gets that
 *    role, every other chat the one the computer works out. A choice that
 *    cannot be given then ends `refused`, and its chat has the role that was
 *    worked out. A list that comes later is not kept, and no chat is changed
 *    for it.
 * 5. An ordinary change of a chat always wins: its choice leaves the list, made
 *    or not.
 * 6. A client has one request for a task on its way at a time, so that no older
 *    list replaces a newer one. It never turns a save that was not kept, or a
 *    choice that was refused, into an ordinary change by itself: somebody may
 *    have moved the chat since.
 *
 * Closed in 1.0: the kinds of answer, the statuses of a choice, and the kinds
 * of place and of connection. A new one needs a new major version. A refusal's
 * `reason`, a connection's `provider` and the `reason` of `none` are open text.
 */
import { z } from "zod";
import { defineRpcContract } from "@traycer/protocol/framework/index";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { changeChatRoleResponseSchema } from "@traycer/protocol/host/epic/chat-role-change";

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

/**
 * What a chat becomes: a bot, or a worker (`agent`) or a thread of the bot
 * `botChatId`. Not the place of `epic.changeChatRole`: that one is for a chat
 * that has a role.
 */
export const chatChoicePlaceSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("bot") }),
    z.object({ kind: z.literal("agent"), botChatId: z.string().min(1) }),
    z.object({ kind: z.literal("thread"), botChatId: z.string().min(1) }),
  ]),
);
export type ChatChoicePlace = z.infer<typeof chatChoicePlaceSchema>;

const choiceShape = {
  /** The id `epic.listChatsDuringMigration` uses for the chat. */
  chatId: lazySchema(() => z.string().min(1)),
  place: chatChoicePlaceSchema,
};

const answeredChoiceShape = {
  ...choiceShape,
  /**
   * The chat it stands under at this place, worked out by the computer. `null`
   * for a bot.
   */
  parentChatId: lazySchema(() => z.string().min(1).nullable()),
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

/** As in `epic.changeChatRole`, with some of its reasons. */
const refusalSchema = lazySchema(() =>
  changeChatRoleResponseSchema.shape.stopped.unwrap(),
);

/**
 * One choice, and what became of it:
 *
 * - `waiting`: the chat has no role yet.
 * - `changed`: it has the chosen role and place.
 * - `refused`: it has another one.
 */
const chatChoiceSchema = lazySchema(() =>
  z.discriminatedUnion("status", [
    z.object({
      ...answeredChoiceShape,
      status: z.enum(["waiting", "changed"]),
    }),
    refusalSchema.extend({
      ...answeredChoiceShape,
      status: z.literal("refused"),
    }),
  ]),
);
export type ChatChoice = z.infer<typeof chatChoiceSchema>;

/** Rule 3, as far as the list alone can show it. */
function standWhereTheyWereChosen(choices: readonly ChatChoice[]): boolean {
  const chosen = new Map(
    choices.map((choice) => [choice.chatId, choice.place.kind]),
  );
  return choices.every(({ place, parentChatId }) => {
    if (place.kind === "bot") return parentChatId === null;
    if ((chosen.get(place.botChatId) ?? "bot") !== "bot") return false;
    if (parentChatId === place.botChatId) return true;
    return (
      place.kind === "agent" &&
      parentChatId !== null &&
      !chosen.has(parentChatId)
    );
  });
}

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
        .refine(namesEachChatOnce, REPEATED_CHAT)
        .refine(standWhereTheyWereChosen, {
          message: "Each choice stands where its place puts it.",
        }),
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
