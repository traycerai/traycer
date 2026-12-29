import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type { ChatChoicesResponse } from "@traycer/protocol/host/epic/chat-choices";
import type { ChatDuringMigration } from "@traycer/protocol/host/epic/chats-during-migration";
import {
  beforeNowPairs,
  type BeforeNowChat,
  type BeforeNowPair,
} from "@/components/migration-lesson/before-now-pairs";
import {
  choicesOf,
  placeOf,
  samePlace,
  type Choices,
  type WaitingChats,
} from "@/lib/chat-choices/chat-places";
import { displayTitle } from "@/lib/display-title";

const NOTHING_CHOSEN: Choices = new Map();

/**
 * One person's chats of the task that migrates, oldest first: those the server
 * lists and those their computer named, each chat once. What the computer says
 * of a chat stands, and only it knows what a chat becomes. Its roles count with
 * `rolesCount`: else they are of a try or a connection that is over.
 */
export function waitChats(
  server: readonly CloudChatSummary[],
  computer: readonly ChatDuringMigration[],
  rolesCount: boolean,
): readonly BeforeNowChat[] {
  const ofServer = new Map(server.map((row) => [row.identity.chatId, row]));
  const ofComputer = new Map(computer.map((chat) => [chat.chatId, chat]));
  const roleOf = (chatId: string | null): ChatDuringMigration["role"] =>
    (rolesCount && ofComputer.get(chatId ?? "")?.role) || null;
  const named = computer.map((chat) => ({
    ...chat,
    // Without a role either, it can stand under a chat of another computer.
    parentChatId:
      chat.parentChatId === null && chat.role === null
        ? (ofServer.get(chat.chatId)?.parentChatId ?? null)
        : chat.parentChatId,
  }));
  const others = server
    .filter((row) => !ofComputer.has(row.identity.chatId))
    .map((row) => ({
      chatId: row.identity.chatId,
      title: row.title ?? "",
      parentChatId: row.parentChatId,
      createdAt: row.createdAt,
      archived: row.isArchived,
    }));
  return [...others, ...named]
    .toSorted((a, b) => a.createdAt - b.createdAt)
    .map(({ chatId, title, parentChatId, archived }): BeforeNowChat => {
      const role = roleOf(chatId);
      return {
        id: chatId,
        name: displayTitle(title, "chat"),
        appearance: null,
        wasUnder: parentChatId,
        kind: kindOf(role),
        // A thread of a known bot does not wait for the chat above it.
        isUnder: roleOf(parentChatId) === null ? null : parentChatId,
        threadOf: role?.kind === "thread" ? role.botChatId : null,
        isNew: false,
        isArchived: archived,
      };
    });
}

function kindOf(
  role: { readonly kind: "bot" | "agent" | "thread" } | null,
): BeforeNowChat["kind"] {
  if (role === null) return "not-known";
  return role.kind === "agent" ? "worker" : role.kind;
}

/**
 * The same chats, each chosen one where the `answer` of their `computer` has it.
 * What stands under such a chat goes along. Only a thread does not: it stays with
 * its bot, also when it was started in a chat that goes to another one.
 */
export function withChoices(
  chats: readonly BeforeNowChat[],
  computer: WaitingChats,
  answer: ChatChoicesResponse | null,
): readonly BeforeNowChat[] {
  if (answer?.kind !== "choices" || answer.choices.length === 0) return chats;
  const choices = choicesOf(answer);
  const chosen = new Map(answer.choices.map((each) => [each.chatId, each]));
  const goesAway = (chatId: string): boolean =>
    !samePlace(
      placeOf(chatId, computer, choices),
      placeOf(chatId, computer, NOTHING_CHOSEN),
    );
  return chats.map((chat) => {
    const choice = chosen.get(chat.id);
    if (choice !== undefined) {
      const { place, parentChatId } = choice;
      return {
        ...chat,
        kind: kindOf(place),
        isUnder: parentChatId,
        threadOf: place.kind === "thread" ? place.botChatId : null,
      };
    }
    const { kind, isUnder } = chat;
    return kind === "thread" && isUnder !== null && goesAway(isUnder)
      ? { ...chat, isUnder: null }
      : chat;
  });
}

/** Whether it is known of every chat in the numbers what it becomes. */
export function rolesAreKnown(chats: readonly BeforeNowChat[]): boolean {
  return chats.every((chat) => chat.isArchived || chat.kind !== "not-known");
}

/**
 * The two sides while the task migrates. A chat with a role stands at its new
 * place. What the others become is not known, so each stands alone, level with
 * its old row when nothing above it moved.
 */
export function waitPairs(
  chats: readonly BeforeNowChat[],
): readonly BeforeNowPair[] {
  return beforeNowPairs(chats).map((pair) => {
    if (pair.before.length === 0) return pair;
    const groups = new Map(pair.now.map((group) => [group.top, group]));
    const now = pair.before.flatMap(({ chat }) => {
      const group = groups.get(chat);
      if (group !== undefined) return [group];
      return chat.kind === "not-known"
        ? [{ top: chat, threads: [], workers: [], archivedWorkers: 0 }]
        : [];
    });
    return {
      ...pair,
      now,
      movedUnder: now.length === 0 ? pair.movedUnder : null,
    };
  });
}
