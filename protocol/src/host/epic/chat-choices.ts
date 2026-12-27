/**
 * `epic.chatChoices@1.0`: what a person wants their chats to become once
 * their task's migration is over. The task does not open while its data moves,
 * so `epic.changeChatRole` cannot run then: the computer they work with keeps
 * the choices and makes them at the end, each as one ordinary change with its
 * own result and its own undo.
 *
 * `read`, `save` and `takeBack` get the same kind of answer. Nothing is
 * pushed: a client that wants to see changes reads again. Every chat id is the
 * one `epic.listChatsDuringMigration` uses. Optional and off the released
 * floor: a client offers no choice on a computer without it.
 *
 * What the computer does:
 *
 * 1. It takes the requests of one person for one task one after another. The
 *    first of these that applies decides:
 *    - The person may not use it here now, for example without access to the
 *      task: `none`, also for a request that was answered before.
 *    - `life` is not the task's as it is now: every chat is refused with
 *      `not-allowed`.
 *    - It no longer keeps the task's choices: `expired` for every chat, and
 *      `none` for a `read`. Final: nothing is written any more.
 *    - It knows the `requestId`: the same content gets the same `results`
 *      again, whatever became of the choice since, and the rest of the answer
 *      is as things are now. Other content is an error.
 *    - The data has moved: `too-late` for every chat of a `save`.
 *    - `seen` is not the number of the chat's entry, or not 0 for a chat
 *      without one, so the choice was changed or dropped since: that chat is
 *      refused with `changed-since-asked`.
 *    - A `takeBack` succeeds while the choice is `waiting` and is not being
 *      made, also after the data has moved. Else `too-late`: it is being made,
 *      was made, ended `refused`, was taken back before, or has no entry.
 *    - A `save` succeeds if rules 2 and 3 let it.
 *    The last three are asked for each chat by itself: one that is refused
 *    does not stop the others.
 * 2. A chat goes only to a chat that is certainly a bot now and that no
 *    standing choice makes something else, else `not-a-bot`; an archived bot
 *    is `bot-archived`. A choice stands until it is taken back. A thread goes
 *    right under that bot: any other `parentChatId` is `not-a-bot` too, and so
 *    is a bot that the same request names among its `chats`. A chat that other
 *    standing choices go to stays a bot: to make it something else is refused
 *    with `under-a-choice`, unless every one of them goes elsewhere in the
 *    same request. All of it is judged by the choices as they stand after the
 *    request, and there only the chats count that were saved. So neither the
 *    order of the chats nor a refused one leaves a choice under a chat that is
 *    going to be no bot.
 * 3. At most {@link CHAT_CHOICES_MAX_CHATS} choices stand for one task, not
 *    counting those `taken-back`. This is asked last, of the chats that rules 1
 *    and 2 leave, in the order of the request: those past the limit are refused
 *    with `too-many`. So a refused chat takes no place, and a chat that already
 *    has a standing choice takes no new one.
 *    Of the taken back ones it keeps the same number, the newest, and forgets
 *    the older: a chat without an entry fits only `seen` 0, so a write that
 *    knows a forgotten number is still refused. That bounds every answer.
 * 4. A choice is about the place it names, whatever the migration gives the
 *    chat. One that ended `refused` is final and never tried again.
 * 5. Once the data has moved, an ordinary change or undo of the chat wins over
 *    its choice, also when it led away and back: the entry goes with its
 *    `undo`, whatever became of the choice, and one that was still `waiting` is
 *    not made. The `results` of its press stay. That holds too for a chat that
 *    only went along with such a change of another one. But a chat that went
 *    along when a choice was made was not moved by hand: its entry stays. The
 *    entry of a deleted chat goes too. When the bot the chat was to go to was
 *    changed since the save, also away and back, the choice ends `refused` with
 *    `changed-since-asked`.
 *
 * What a client does:
 *
 * 6. It reads every answer through {@link chatChoicesAnswerFor}. What that
 *    refuses counts as no answer, like an error. After no answer, and after
 *    `none`, it sends the same request again: only its own `results` settle a
 *    press, never a `read`.
 * 7. It takes the list of an answer only for the opening of the task and the
 *    connection it asked on. A press takes its own `results` from every answer
 *    to its request, whatever was opened again since. Within one `life` the
 *    list with the highest `number` stands. Two exceptions: an answer that
 *    says `expired` ends its `life` whatever the numbers, so the client drops
 *    all it has of it and takes nothing but `results` from the answers of it
 *    that still come; and `none` hides the list until the next answer.
 * 8. No answer makes it send an ordinary change by itself, `too-late` to the
 *    first sending of a `save` included: another device may have moved the
 *    chat in between. The chat stays where it is until the person asks again.
 * 9. For a chat whose choice is `waiting` it sends no ordinary change, since
 *    this computer can still make the choice. It asks for the `mark` of
 *    `epic.previewChatRoleChange` first, then sends the `takeBack`, and only
 *    after `taken-back` the change with that very mark. A mark from after the
 *    take back would hide that somebody moved the chat while the answer was
 *    away. Without a mark from before, the person is asked again.
 * 10. To take back what one press did, `seen` is the `number` in that press's
 *    own result, never the one in the newest `choices`: that can be another
 *    device's choice.
 * 11. Different writes are on their way at the same time, so it waits for the
 *    outcome of one before it sends another that depends on it. Each has a
 *    `requestId` of its own, kept for every repeat of it.
 *
 * Closed in 1.0: the kinds of request and answer, the statuses of `results`
 * and `choices`, the kinds of place and the kinds of connection. A reader
 * refuses the whole answer for a value it does not know, so a new one needs a
 * new major version. Open text, to be extended at will: a refusal's `reason`,
 * a connection's `provider` and the `reason` of `none`.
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
 * The most chats one request may name, the most choices that can stand for one
 * task, and the most that are kept once they were taken back.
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
 * Each save and each take back gives the chat's entry a new number, and none
 * is used twice. What becomes of a choice leaves its number as it is.
 */
const choiceNumberSchema = lazySchema(() => z.number().int().positive());

/**
 * What a `save` or a `takeBack` did for one chat:
 *
 * - `saved`, `taken-back`: done, and stored on that computer. `number` is the
 *   one this press gave the entry, also when it is said again later.
 * - `too-late`: no choice can be saved any more (`save`), or there is none to
 *   take back any more (`takeBack`). Nothing was done.
 * - `expired`: the computer no longer keeps the task's choices.
 * - `refused`: nothing was done for this chat.
 */
const chatChoiceResultSchema = lazySchema(() =>
  z.discriminatedUnion("status", [
    z.object({
      chatId: chatIdSchema,
      status: z.enum(["saved", "taken-back"]),
      number: choiceNumberSchema,
    }),
    z.object({
      chatId: chatIdSchema,
      status: z.enum(["too-late", "expired"]),
    }),
    refusedSchema,
  ]),
);
export type ChatChoiceResult = z.infer<typeof chatChoiceResultSchema>;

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
         * Rises with every change of anything below but `results`, so also
         * when `open` ends.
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
          .refine(namesEachChatOnce, REPEATED_CHAT)
          .refine(
            (choices) => {
              const takenBack = choices.filter(
                (choice) => choice.status === "taken-back",
              ).length;
              return (
                takenBack <= CHAT_CHOICES_MAX_CHATS &&
                choices.length - takenBack <= CHAT_CHOICES_MAX_CHATS
              );
            },
            { message: "More choices than are kept for one task." },
          ),
        /**
         * What `epic.changeChatRole` takes to undo a choice that `changed`, in
         * the order in which they have to be undone: the last one made comes
         * first. A change that never could be undone has no entry. One whose
         * `until` has passed keeps it, since the clock does not raise `number`.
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
      )
      .refine(
        ({ results, open, places, choices }) =>
          !results.some((result) => result.status === "expired") ||
          (results.every((result) => result.status === "expired") &&
            !open &&
            places.length + choices.length === 0),
        { message: "Once the choices have expired, nothing is left of them." },
      ),
    z.object({
      kind: z.literal("none"),
      /** Why this computer keeps no choices for this task. For logs. */
      reason: z.string().min(1),
    }),
  ]),
);
export type ChatChoicesResponse = z.infer<typeof chatChoicesResponseSchema>;

/**
 * The answer to `request`, as a client may use it: it has the shape of 1.0,
 * and one result for exactly the chats of the request, each an outcome that
 * this kind of request can have. `null` otherwise. The transport hands on an
 * answer of the same version unread, and the schema alone cannot see the
 * request.
 */
export function chatChoicesAnswerFor(
  request: ChatChoicesRequest,
  answer: unknown,
): ChatChoicesResponse | null {
  const read = chatChoicesResponseSchema.safeParse(answer);
  if (!read.success) return null;
  if (read.data.kind === "none") return read.data;
  const { results } = read.data;
  const asked =
    request.kind === "read" ? [] : request.chats.map((chat) => chat.chatId);
  const named = new Set(results.map((result) => result.chatId));
  const otherOutcome = request.kind === "save" ? "taken-back" : "saved";
  return named.size === asked.length &&
    asked.every((chatId) => named.has(chatId)) &&
    results.every((result) => result.status !== otherOutcome)
    ? read.data
    : null;
}

export const epicChatChoicesV10 = defineRpcContract({
  method: "epic.chatChoices",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: chatChoicesRequestSchema,
  responseSchema: chatChoicesResponseSchema,
});
