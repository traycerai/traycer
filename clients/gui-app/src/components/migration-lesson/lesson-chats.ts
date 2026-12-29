import type { BeforeNowChat } from "@/components/migration-lesson/before-now-pairs";
import { displayTitle, type DisplayTitleKind } from "@/lib/display-title";
import type {
  ChatProjection,
  ChatsSlice,
} from "@/stores/epics/open-epic/types";

const TITLE_KIND: Record<BeforeNowChat["kind"], DisplayTitleKind> = {
  bot: "bot",
  thread: "thread",
  worker: "agent",
  "not-known": "chat",
};

/**
 * The person's chats of the open task, oldest first, as they stood before the
 * migration of `migratedAt` and as they are now.
 */
export function lessonChats(
  chats: ChatsSlice,
  migratedAt: number,
): readonly BeforeNowChat[] {
  return chats.allIds
    .map((id) => chats.byId[id])
    .filter((chat) => !chat.pendingMove)
    .toSorted((a, b) => a.createdAt - b.createdAt)
    .map((chat): BeforeNowChat => {
      const kind = kindOf(chat);
      const isUnder = chat.originThreadId || chat.parentId || null;
      const stoodUnder = historyOf(chat)?.parentBefore;
      return {
        id: chat.id,
        name: displayTitle(chat.title, TITLE_KIND[kind]),
        appearance: chat.appearance ?? null,
        // Without a word on it, its place never changed.
        wasUnder: stoodUnder === undefined ? isUnder : stoodUnder || null,
        kind,
        isUnder,
        threadOf: chat.threadOf ?? null,
        isNew: !wasThere(chat, migratedAt),
        isArchived: chat.archivedAt !== null,
      };
    });
}

/** Whether nothing of a chat changed that the two sides are made of. */
export function isSameChat(a: BeforeNowChat, b: BeforeNowChat): boolean {
  return (
    a.name === b.name &&
    a.wasUnder === b.wasUnder &&
    a.kind === b.kind &&
    a.isUnder === b.isUnder &&
    a.threadOf === b.threadOf &&
    a.isNew === b.isNew &&
    a.isArchived === b.isArchived &&
    // Each answer brings a new object.
    JSON.stringify(a.appearance) === JSON.stringify(b.appearance)
  );
}

/** What its computer says the chat is, never what its place makes it look like. */
function kindOf(chat: ChatProjection): BeforeNowChat["kind"] {
  if (chat.threadOf !== undefined) return "thread";
  switch (chat.chatKind) {
    case "bot":
    case "thread":
      return chat.chatKind;
    case "agent":
      return "worker";
    default:
      return "not-known";
  }
}

/** `createdAt` is 0 for a chat without a date. */
function wasThere(chat: ChatProjection, migratedAt: number): boolean {
  const history = historyOf(chat);
  return (
    chat.createdAt > 0 &&
    chat.createdAt < migratedAt &&
    history?.state !== "new" &&
    history?.madeNew !== true
  );
}

/** What its computer says of the chat's old history, `null` for nothing. */
function historyOf(chat: ChatProjection) {
  const { oldHistory } = chat;
  return oldHistory === undefined || oldHistory.state === "unavailable"
    ? null
    : oldHistory;
}
