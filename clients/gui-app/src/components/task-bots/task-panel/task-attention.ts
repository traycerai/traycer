import { createContext } from "react";

export const tones = ["needs-you", "failed", "unread"] as const;
export type AttentionTone = (typeof tones)[number];

export interface AttentionItem {
  readonly id: string;
  readonly tone: AttentionTone;
  readonly updatedAt: number;
  readonly kind: "chat" | "artifact" | "terminal";
}

/** The ticked statuses, a chat of any of them matching; none is no filter. */
export type AttentionFilter = readonly AttentionTone[];
export function matchesAttention(
  item: AttentionItem | undefined,
  filter: AttentionFilter,
) {
  return item !== undefined && filter.includes(item.tone);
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
  filter: [],
  setFilter: () => {},
  items: [],
  chats: new Map(),
  open: () => {},
});

/**
 * Opens a chat's item when the list is filtered to it. Returns whether the
 * press was handled here, which it also is when the chat could not be opened
 * because it is being moved. The function never changes, so a row that asks on
 * a press is not drawn again each time some chat starts or stops needing
 * attention.
 */
export const AttentionPreviewContext = createContext<
  (chatId: string) => boolean
>(() => false);

/** The items a phone chooser draws its dots from, outside the task panel. */
export const ChooserAttentionItems = createContext<
  readonly AttentionItem[] | null
>(null);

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
