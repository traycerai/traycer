import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";

const kinds = new Map<string, ChatTitleKind>();
const keyOf = (taskId: string, chatId: string) => taskId + "\u0000" + chatId;

/** Names a chat's kind for the sentences its session writes. */
export function nameChatKind(
  taskId: string,
  chatId: string,
  kind: ChatTitleKind,
): void {
  kinds.set(keyOf(taskId, chatId), kind);
}

export function forgetChatKinds(): void {
  kinds.clear();
}

export function chatTitleKindForTask(
  taskId: string,
  chatId: string,
): ChatTitleKind {
  return kinds.get(keyOf(taskId, chatId)) ?? "chat";
}
