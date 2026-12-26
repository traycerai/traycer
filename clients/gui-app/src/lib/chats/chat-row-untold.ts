import type { OpenEpicState } from "@/stores/epics/open-epic/store";

/**
 * Whether the task has yet to be told of this chat: its first list of chats is
 * not in, and that answer can still hold the row that says what the chat is.
 */
export function chatRowUntold(
  state: Pick<
    OpenEpicState,
    "chats" | "chatRecordListAuthoritative" | "chatRecordListFailed"
  >,
  chatId: string,
): boolean {
  return (
    !Object.hasOwn(state.chats.byId, chatId) &&
    !state.chatRecordListAuthoritative &&
    !state.chatRecordListFailed
  );
}
