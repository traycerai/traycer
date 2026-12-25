import { foldUnicodeCi } from "@traycer/protocol/common/mysql-unicode-ci";
import type {
  ChatKind,
  ChatRecordSummaryV116,
} from "@traycer/protocol/host/epic/chat-records";

import {
  censusOf,
  isSettledBot,
  type ClassifiableTaskChat,
  type TaskChatCensus,
} from "./classify-task-chat";
import { taskChatCensus, type TaskChatCensusState } from "./task-chat-census";

/** The chat lists a title search's row belongs to: Bots, Threads or Workers. */
export type ChatSearchSlice = "bots" | "threads" | "workers";

const NO_CHATS = censusOf({ chatIds: [], uncheckedChatIds: [] });

/**
 * The list a search row belongs on by the wire's role rules its own facts
 * decide: a stated kind, a stated thread, no parent. A row they leave to its
 * parent is a Workers row, whatever the parent turns out to be.
 */
export function chatSearchSlice(chat: ClassifiableTaskChat): ChatSearchSlice {
  if (chat.chatKind !== null) return sliceOfKind(chat.chatKind);
  if (chat.threadOf !== null) return "threads";
  return chat.parentId === null ? "bots" : "workers";
}

/**
 * Whether only the task's own census reads `chat` as a bot: a team's or an
 * unchecked chat under a parent the viewer is not shown. The wire's role
 * rules give it no role, so a title search asked for bots never names it, and
 * a surface that lists it as a bot matches its title itself.
 */
export function isBotByCensusAlone(
  chat: ClassifiableTaskChat,
  census: TaskChatCensus,
): boolean {
  return chatSearchSlice(chat) === "workers" && isSettledBot(chat, census);
}

/** Whether `title` matches a search for `text` as a host's title search matches: it contains it. */
export function titleContains(title: string, text: string): boolean {
  return foldUnicodeCi(title, "preserve").includes(
    foldUnicodeCi(text.trim(), "preserve"),
  );
}

/**
 * The held census with the search's own rows added as chats the viewer is
 * shown, so a match under another match reads as its child. A parent that is
 * neither leaves the row unsettled, as it leaves a held one.
 */
export function chatSearchCensus(
  state: TaskChatCensusState | null,
  rows: ReadonlyArray<ChatRecordSummaryV116>,
): TaskChatCensus {
  const held = state === null ? NO_CHATS : taskChatCensus(state);
  return {
    ...held,
    chatIds: new Set([...held.chatIds, ...rows.map((row) => row.chatId)]),
  };
}

/**
 * Whether a held chat is the chat a search row names: the same owner and
 * host, where the held chat names them. A same-id row of another owner or
 * host is another chat.
 */
export function heldChatIsRow(
  held: { readonly ownerUserId: string | null; readonly hostId: string | null },
  row: ChatRecordSummaryV116,
): boolean {
  return (
    (held.ownerUserId === null || held.ownerUserId === row.ownerUserId) &&
    (held.hostId === null || held.hostId === row.originHostId)
  );
}

function sliceOfKind(kind: ChatKind): ChatSearchSlice {
  if (kind === "bot") return "bots";
  if (kind === "thread") return "threads";
  return "workers";
}
