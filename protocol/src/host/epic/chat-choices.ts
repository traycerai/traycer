/**
 * `epic.chatChoices@1.0`: what a person wants their chats to become once
 * their task's migration is over. The task does not open while its data moves,
 * so `epic.changeChatRole` cannot run then: the computer they work with keeps
 * the choices and makes them at the end, each as one ordinary change with its
 * own result and its own undo.
 *
 * Three requests, `read`, `save` and `takeBack`, and one answer for all
 * three. The rules both sides keep:
 *
 * 1. The first outcome of a `requestId` counts for good. The same id with the
 *    same content always gets the same `results`: before the end, after it,
 *    and when the choice was changed or removed since. The rest of the answer
 *    is as things are now. The id with other content is an error. So a client
 *    without an answer sends the same request again, and never takes a `read`
 *    for what became of a press.
 *    This holds as long as the computer keeps the task's choices. After that
 *    every `save` and `takeBack` gets `expired` for each chat: final, nothing
 *    is written, and the rest of the answer is empty.
 * 2. No answer makes a client send an ordinary change by itself, `too-late`
 *    to the first sending of a `save` included: another device may have moved
 *    the chat in between. The chat stays where it is until the person asks
 *    again.
 * 3. While a choice is `waiting` this computer can still make it, so a client
 *    sends no ordinary change for that chat. It sends `takeBack` first, and
 *    the change only after `taken-back`. A choice that is being made or has
 *    been made is never `taken-back`: that is `too-late`.
 * 4. `seen` that does not fit means another device changed the choice since.
 *    That chat is refused with `changed-since-asked`, the others are not
 *    affected.
 * 5. `life` that does not fit: every chat is refused with `not-allowed`, and
 *    nothing is kept.
 * 6. A choice is about the place it names, whatever the migration gives the
 *    chat. A thread goes right under the chosen bot: `parentChatId` is that
 *    bot, and any other is refused with `not-a-bot`.
 * 7. A choice that ended `refused` is final: the computer never tries it
 *    again. Its entry goes when the chat's place is changed in the ordinary
 *    way, or the chat is deleted.
 * 8. Who asks is looked at before all else, also for a request that was
 *    answered before: the person must have access to the task now, and `life`
 *    must be the task's as it is now. Else rule 5 or `none`, and nothing of
 *    the earlier answer.
 *
 * Nothing is pushed: a client that wants to see changes reads again. Every
 * chat id is the one `epic.listChatsDuringMigration` uses.
 *
 * Optional and off the released floor. A client offers no choice on a
 * computer without it.
 */
import { z } from "zod";
import { defineRpcContract } from "@traycer/protocol/framework/index";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { chatKindSchema } from "@traycer/protocol/host/bot/schemas";
import {
  CHAT_ROLE_CHANGE_REASONS,
  changeChatRoleResponseSchema,
  chatRolePlaceSchema,
} from "@traycer/protocol/host/epic/chat-role-change";

/**
 * The most chats one request may name, and the most choices that can stand for
 * one task: a chat past that is refused with `too-many`.
 */
export const CHAT_CHOICES_MAX_CHATS = 100;

/**
 * Why a choice was refused: the reasons of a role change and two more. On the
 * wire a reason is plain text, as there: a reader shows one it does not know
 * as a refusal without a cause.
 */
export const CHAT_CHOICE_REASONS = [
  ...CHAT_ROLE_CHANGE_REASONS,
  /**
   * Other chats were chosen to go under this one, so it stays a bot until
   * those choices are taken back.
   */
  "under-a-choice",
  /**
   * At the end this bot has threads, active or archived, that would become
   * bots, and `threadsTold` was false. An ordinary change asks with the
   * numbers.
   */
  "needs-confirmation",
] as const;
export type ChatChoiceReason = (typeof CHAT_CHOICE_REASONS)[number];

const chatIdSchema = lazySchema(() => z.string().min(1));

/**
 * This life of the task: one made again under the same id has another. Only
 * the computer that made it reads it.
 */
const lifeSchema = lazySchema(() => z.string().min(1).max(256));

/**
 * Whether the person was told that the chat's threads become bots of their
 * own and its archived threads archived bots. True only when both were said:
 * a thread can be archived, or brought back, before the end.
 */
const threadsToldSchema = lazySchema(() => z.boolean());

function namesEachChatOnce(
  rows: ReadonlyArray<{ readonly chatId: string }>,
): boolean {
  return new Set(rows.map((row) => row.chatId)).size === rows.length;
}
const REPEATED_CHAT = { message: "Each chat id is named once." };

/**
 * The chat, and the `number` of the entry the client knows for it, also of one
 * that is `taken-back`. 0 only when `choices` has no entry for the chat.
 */
const seenChatSchema = lazySchema(() =>
  z.object({ chatId: chatIdSchema, seen: z.number().int().nonnegative() }),
);

const pressShape = {
  epicId: lazySchema(() => z.string().min(1)),
  life: lifeSchema,
  /** Made once per press, and sent again unchanged until its answer arrives. */
  requestId: lazySchema(() => z.uuid()),
};

export const chatChoicesRequestSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("read"), epicId: z.string().min(1) }),
    z.object({
      kind: z.literal("save"),
      ...pressShape,
      place: chatRolePlaceSchema,
      chats: z
        .array(seenChatSchema.extend({ threadsTold: threadsToldSchema }))
        .min(1)
        .max(CHAT_CHOICES_MAX_CHATS)
        .refine(namesEachChatOnce, REPEATED_CHAT),
    }),
    z.object({
      kind: z.literal("takeBack"),
      ...pressShape,
      chats: z
        .array(seenChatSchema)
        .min(1)
        .max(CHAT_CHOICES_MAX_CHATS)
        .refine(namesEachChatOnce, REPEATED_CHAT),
    }),
  ]),
);
export type ChatChoicesRequest = z.infer<typeof chatChoicesRequestSchema>;

/** A refusal reads as in `epic.changeChatRole`. */
const refusedSchema = lazySchema(() =>
  changeChatRoleResponseSchema.shape.stopped.unwrap().extend({
    chatId: chatIdSchema,
    status: z.literal("refused"),
  }),
);

/**
 * What a `save` or a `takeBack` did for one chat:
 *
 * - `saved`, `taken-back`: done, and stored on that computer.
 * - `too-late`: no choice can be saved any more (`save`), or this one is being
 *   made or was made (`takeBack`). Nothing was done.
 * - `expired`: the computer no longer keeps the task's choices.
 * - `refused`: nothing was done for this chat.
 */
const chatChoiceResultSchema = lazySchema(() =>
  z.discriminatedUnion("status", [
    z.object({
      chatId: chatIdSchema,
      status: z.enum(["saved", "taken-back", "too-late", "expired"]),
    }),
    refusedSchema,
  ]),
);
export type ChatChoiceResult = z.infer<typeof chatChoiceResultSchema>;

/**
 * Each save and each take back gives the chat's entry a new number, and none
 * is used twice. What becomes of a choice leaves its number as it is.
 */
const choiceNumberSchema = lazySchema(() => z.number().int().positive());

const standingChoiceShape = {
  chatId: chatIdSchema,
  number: choiceNumberSchema,
  place: chatRolePlaceSchema,
  /** As it was saved, so that any device can save the same choice again. */
  threadsTold: threadsToldSchema,
};

/**
 * One chat's choice, and what became of it:
 *
 * - `waiting`: not made yet, and this computer can still make it.
 * - `changed`: made.
 * - `already-there`: the migration gave the chat this place anyway.
 * - `refused`: it will not be made.
 * - `taken-back`: no choice any more. The entry stays for its number.
 */
const chatChoiceSchema = lazySchema(() =>
  z.discriminatedUnion("status", [
    z.object({
      ...standingChoiceShape,
      status: z.enum(["waiting", "changed", "already-there"]),
    }),
    refusedSchema.extend(standingChoiceShape),
    z.object({
      chatId: chatIdSchema,
      number: choiceNumberSchema,
      status: z.literal("taken-back"),
      place: z.null(),
      threadsTold: z.literal(false),
    }),
  ]),
);
export type ChatChoice = z.infer<typeof chatChoiceSchema>;

export const chatChoicesResponseSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z
      .object({
        kind: z.literal("choices"),
        life: lifeSchema,
        /**
         * Rises with every change of anything below. An answer can be
         * overtaken by a later one: from one with a lower number than a client
         * has for the same `life`, it takes nothing but `results`.
         */
        number: z.number().int().nonnegative(),
        /**
         * A choice can still be saved. False, for good, once the data has
         * moved.
         */
        open: z.boolean(),
        /** What a chat can be chosen to become here. */
        places: z.array(chatKindSchema),
        /** One per chat of a `save` or a `takeBack`. Empty for a `read`. */
        results: z
          .array(chatChoiceResultSchema)
          .max(CHAT_CHOICES_MAX_CHATS)
          .refine(namesEachChatOnce, REPEATED_CHAT),
        /** All that is kept for this person and this task. */
        choices: z
          .array(chatChoiceSchema)
          .refine(namesEachChatOnce, REPEATED_CHAT),
        /**
         * What `epic.changeChatRole` takes to undo a choice that `changed`, in
         * the order in which they have to be undone: the last one made comes
         * first. A change that cannot be undone has no entry.
         */
        undo: z
          .array(
            changeChatRoleResponseSchema.shape.undo
              .unwrap()
              .extend({ chatId: chatIdSchema }),
          )
          .refine(namesEachChatOnce, REPEATED_CHAT),
      })
      .refine(
        ({ choices, undo }) => {
          const changed = new Set(
            choices
              .filter((choice) => choice.status === "changed")
              .map((choice) => choice.chatId),
          );
          return undo.every((entry) => changed.has(entry.chatId));
        },
        { message: "An undo belongs to a choice that changed its chat." },
      ),
    z.object({
      kind: z.literal("none"),
      /** Why this computer keeps no choices for this task. For logs. */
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
