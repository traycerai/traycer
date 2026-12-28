import { choicesOf, type WaitingChats } from "@/lib/chat-choices/chat-places";
import type {
  LastPress,
  TaskChoices,
} from "@/lib/chat-choices/chat-choices-store";
import { displayTitle } from "@/lib/display-title";

const KINDS = { bot: "bot", agent: "worker", thread: "thread" } as const;

/** The name of a chat in the wait, where most are not known to be a bot yet. */
export function waitingName({ title }: { readonly title: string }): string {
  return displayTitle(title, "chat");
}

/** "Webhook handler will work for Checkout page redesign", in its parts. */
export interface ChosenWords {
  readonly name: string;
  readonly words: string;
  /** The name of the bot at its end, `null` without one. */
  readonly bot: string | null;
}

/** What the last press made of its chat, `null` when that one is gone. */
export function chosenWords(
  { chatIds, made }: LastPress,
  chats: WaitingChats,
): ChosenWords | null {
  const [chatId] = chatIds;
  const chat = chats.get(chatId);
  if (chat === undefined) return null;
  const name = waitingName(chat);
  const place = choicesOf(made).get(chatId);
  const before = chat.role?.kind ?? null;
  if (place === undefined)
    return before === null
      ? null
      : { name, words: `stays a ${KINDS[before]}`, bot: null };
  if (place.kind !== "agent" || before !== "agent")
    return { name, words: `will be a ${KINDS[place.kind]}`, bot: null };
  const bot = chats.get(place.botChatId);
  return bot === undefined
    ? null
    : { name, words: "will work for", bot: waitingName(bot) };
}

/**
 * What the bottom line says of the choices that are kept, `null` while there are
 * none or they are not drawn.
 */
export function keptWords(
  {
    chats,
    task,
  }: {
    readonly chats: WaitingChats | null;
    readonly task: Pick<TaskChoices, "newest">;
  },
  hasFailed: boolean,
): string | null {
  const count = chats === null ? 0 : choicesOf(task.newest).size;
  if (count === 0) return null;
  const what =
    count === 1 ? "Your change is" : `Your ${String(count)} changes are`;
  return `${what} ${hasFailed ? "kept" : "applied at the end"}.`;
}
