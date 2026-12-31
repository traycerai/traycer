import type { ChatActivityTimelineItem } from "./chat-activity-groups";
import { segmentKey } from "@/stores/chats/segment-block-ids";

/** Keep one record's component mounted when a sibling reuses its id. */
export function timelineRenderKeys(
  items: readonly ChatActivityTimelineItem[],
): string[] {
  return distinctRenderKeys(
    items.map((item) => {
      if (item.kind === "segment")
        return { kind: item.segment.kind, id: segmentKey(item.segment) };
      if (
        item.kind === "promoted_subagent" &&
        item.segment.sourceMessageId !== undefined
      )
        return { kind: item.kind, id: segmentKey(item.segment) };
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
  items: ReadonlyArray<{ readonly id: string; readonly kind: string }>,
): string[] {
  const used = new Set<string>();
  return items.map((item) => {
    // JSON, not `kind:id`, so no id can spell another item's key.
    const base = JSON.stringify([item.kind, item.id]);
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
