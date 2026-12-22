import { createContext } from "react";
import { chatFailureKey } from "@/stores/notifications/notification-indicator-state";
import type { TaskChatRow } from "./task-bots-model";

export const tones = ["needs-you", "failed", "unread"] as const;
export type AttentionTone = (typeof tones)[number];

export interface AttentionItem {
  readonly id: string;
  readonly tone: AttentionTone;
  readonly updatedAt: number;
  readonly kind: "chat" | "artifact" | "terminal";
}

export type AttentionFilter = AttentionTone | "pending" | null;
export function matchesAttention(
  item: AttentionItem | undefined,
  filter: AttentionFilter,
) {
  return item !== undefined && (filter === "pending" || item.tone === filter);
}

interface Attention {
  readonly counts: Readonly<Record<AttentionTone, number>>;
  readonly filter: AttentionFilter;
  readonly setFilter: (filter: AttentionFilter) => void;
  readonly items: readonly AttentionItem[];
  readonly chats: ReadonlyMap<string, AttentionItem>;
  readonly open: (item: AttentionItem) => void;
}
export const AttentionContext = createContext<Attention>({
  counts: { "needs-you": 0, failed: 0, unread: 0 },
  filter: null,
  setFilter: () => {},
  items: [],
  chats: new Map(),
  open: () => {},
});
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

export function orderAttention(items: AttentionItem[]) {
  return items.sort(
    (a, b) =>
      tones.indexOf(a.tone) - tones.indexOf(b.tone) ||
      Number(a.kind === "artifact") - Number(b.kind === "artifact") ||
      b.updatedAt - a.updatedAt,
  );
}

export function nextAttention(
  items: readonly AttentionItem[],
  current: AttentionItem | null,
  direction: 1 | -1,
): AttentionItem | undefined {
  const index =
    current === null
      ? -1
      : items.findIndex(
          (item) => item.kind === current.kind && item.id === current.id,
        );
  if (index === -1) return direction === 1 ? items.at(0) : items.at(-1);
  return items.at((index + direction + items.length) % items.length);
}
