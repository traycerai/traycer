import { useLayoutEffect, useRef } from "react";
import type { StoreApi } from "zustand/vanilla";
import type { ActivityGroupOpenState } from "@/stores/chats/activity-group-open-store-context";
import type { FoldedOutsideRows } from "./courier-outside-folds";
import {
  activityPartKey,
  conversationId,
  useOpenActivity,
} from "./outside-fold-open";

/**
 * An index backfill or a newly loaded boundary may change a line's key.
 * Follow its surviving parts into the replacement intervals. A conversation
 * remains pinned even when it has fallen out of the four previews.
 */
export function useRetainActivity(
  store: StoreApi<ActivityGroupOpenState>,
  lines: FoldedOutsideRows["lines"],
  targets: FoldedOutsideRows["targets"],
): readonly string[] {
  const opened = useOpenActivity(store);
  const previous = useRef(lines);
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = lines;
    if (before === lines) return;
    const { openIds, setOpen } = store.getState();
    for (const id of opened) {
      const line = before.get(id);
      if (!line || lines.get(id) === line) continue;
      for (const group of line.conversations) {
        const expanded = openIds.has(conversationId(id, group.id));
        for (const part of group.parts) {
          const next = targets.get(activityPartKey(part));
          if (!next) continue;
          if (next.line !== id) setOpen(next.line, true);
          if (expanded && !openIds.has(next.conversation))
            setOpen(next.conversation, true);
        }
      }
    }
  }, [lines, opened, store, targets]);
  return opened;
}
