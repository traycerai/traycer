import { chatFailureKey } from "@/stores/notifications/notification-indicator-state";
import {
  orderAttention,
  type AttentionItem,
  type AttentionTone,
} from "./task-attention";
import type { TaskChatRow } from "./task-bots-model";

export function taskAttention({
  chats,
  needsYou,
  failures,
  unread,
  artifacts,
}: {
  chats: readonly Pick<TaskChatRow, "hostId" | "id" | "updatedAt">[];
  needsYou: ReadonlyMap<string, unknown>;
  failures: ReadonlyMap<string, boolean>;
  unread: ReadonlyMap<string, boolean>;
  artifacts: readonly { id: string; updatedAt: number }[];
}): AttentionItem[] {
  const items: AttentionItem[] = [];
  for (const chat of chats) {
    const key =
      chat.hostId === null ? null : chatFailureKey(chat.hostId, chat.id);
    let tone: AttentionTone | null = null;
    if (needsYou.has(chat.id)) tone = "needs-you";
    else if (key !== null && failures.get(key)) tone = "failed";
    else if (key !== null && unread.get(key)) tone = "unread";
    if (tone !== null)
      items.push({
        kind: "chat",
        id: chat.id,
        updatedAt: chat.updatedAt,
        tone,
      });
  }
  for (const { id, updatedAt } of artifacts)
    items.push({ kind: "artifact", id, updatedAt, tone: "unread" });
  return orderAttention(items);
}
