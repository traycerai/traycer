import type {
  ChatKind,
  ChatRecordSummaryV112,
} from "@traycer/protocol/host/epic/chat-records";

import type {
  ClassifiableTaskChat,
  TaskChatCensus,
} from "./classify-task-chat";
import { taskChatCensus, type TaskChatCensusState } from "./task-chat-census";

/** The chat lists a title search's row belongs to: Bots, Threads or Workers. */
export type ChatSearchSlice = "bots" | "threads" | "workers";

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
 * The held census with the search's own rows added as chats the viewer is
 * shown, so a match under another match reads as its child. A parent that is
 * neither leaves the row unsettled, as it leaves a held one.
 */
export function chatSearchCensus(
  state: TaskChatCensusState | null,
  rows: ReadonlyArray<ChatRecordSummaryV112>,
): TaskChatCensus {
  const heldCensus = state === null ? null : taskChatCensus(state);
  return {
    chatIds: new Set([
      ...(heldCensus?.chatIds ?? []),
      ...rows.map((row) => row.chatId),
    ]),
    artifactIds: heldCensus === null ? null : heldCensus.artifactIds,
    uncheckedChatIds: heldCensus?.uncheckedChatIds ?? new Set<string>(),
  };
}

/**
 * Whether a held chat is the chat a search row names: the same owner and
 * host, where the held chat names them. A same-id row of another owner or
 * host is another chat.
 */
export function heldChatIsRow(
  held: { readonly ownerUserId: string | null; readonly hostId: string | null },
  row: ChatRecordSummaryV112,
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
