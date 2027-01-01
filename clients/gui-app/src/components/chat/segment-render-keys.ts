import type { ChatActivityTimelineItem } from "./chat-activity-groups";
import type { MessageSegment } from "@/stores/composer/chat-store";
import { segmentKey } from "@/stores/chats/segment-block-ids";

interface RenderKeyItem {
  readonly kind: string;
  readonly id: string;
  /** Tells the item from an earlier one with its kind and id. */
  readonly address?: string;
}

/**
 * A block goes by its own id, which every copy of a chat has. Its address names
 * the record it came from, which the cloud's copy lacks: a key made of it would
 * remount the block when a computer takes over serving the chat.
 */
export function segmentRenderItem(segment: MessageSegment): RenderKeyItem {
  return {
    kind: segment.kind,
    id: segment.id,
    address: segmentKey(segment),
  };
}

export function timelineRenderKeys(
  items: readonly ChatActivityTimelineItem[],
): string[] {
  return distinctRenderKeys(
    items.map((item) => {
      if (item.kind === "segment") return segmentRenderItem(item.segment);
      if (item.kind === "promoted_subagent")
        return { kind: item.kind, id: item.id, address: item.renderId };
      return item;
    }),
  );
}

/**
 * React keys for one list of transcript items, unique even where two blocks of
 * different kinds share a block id.
 *
 * Codex can give a command and its approval the same ID. Include the
 * stable kind (`replaceBlock` preserves it) to distinguish them. Keys
 * based on sibling position would remount a row and lose its open state
 * when another row disappears.
 */
export function distinctRenderKeys(
  items: ReadonlyArray<RenderKeyItem>,
): string[] {
  const used = new Set<string>();
  return items.map((item) => {
    // JSON, not `kind:id`, so no id can spell another item's key.
    const plain = JSON.stringify([item.kind, item.id]);
    const base =
      used.has(plain) && item.address !== undefined
        ? JSON.stringify([item.kind, item.address])
        : plain;
    let key = base;
    // Same kind AND id twice is not a shape the accumulator produces; suffixed
    // anyway, because a duplicate key is the failure this exists to prevent.
    for (let suffix = 2; used.has(key); suffix += 1) {
      key = `${base}#${suffix}`;
    }
    used.add(key);
    return key;
  });
}
