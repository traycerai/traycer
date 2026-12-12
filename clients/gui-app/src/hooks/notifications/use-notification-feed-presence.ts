import {
  useCallback,
  useLayoutEffect,
  useReducer,
  useRef,
  type RefObject,
} from "react";
import { useReducedMotion } from "motion/react";
import {
  holdDepartingRows,
  type NotificationFeedItem,
} from "@/lib/notifications/notification-feed-window-model";

const NO_MOUNTED_KEYS: ReadonlySet<string> = new Set();

interface FeedPresentation {
  readonly source: readonly NotificationFeedItem[];
  readonly items: readonly NotificationFeedItem[];
}

function derivePresentation(input: {
  readonly committed: FeedPresentation | null;
  readonly items: readonly NotificationFeedItem[];
  readonly preserveRowExit: boolean;
  readonly reduceMotion: boolean;
  readonly mountedKeys: ReadonlySet<string>;
}): FeedPresentation {
  const { committed, items, preserveRowExit, reduceMotion, mountedKeys } =
    input;
  if (committed !== null && committed.source === items) return committed;
  if (committed === null || !preserveRowExit || reduceMotion) {
    return { source: items, items };
  }
  return {
    source: items,
    items: holdDepartingRows(committed.items, items, mountedKeys),
  };
}

function withoutDepartingKey(
  presentation: FeedPresentation,
  key: string,
): FeedPresentation {
  const items = presentation.items.filter((item) => {
    return item.kind !== "row" || !item.departing || item.key !== key;
  });
  if (items.length === presentation.items.length) return presentation;
  return { source: presentation.source, items };
}

/**
 * The list as drawn: `items`, plus an on-screen row that just left, held in
 * its slot for the exit. The last committed presentation is read from a ref
 * so a discarded render changes nothing, same as the chat tree's row presence.
 */
export function useNotificationFeedPresence(
  items: readonly NotificationFeedItem[],
  preserveRowExit: boolean,
  mountedKeysRef: RefObject<ReadonlySet<string>>,
): {
  readonly presented: readonly NotificationFeedItem[];
  readonly completeExit: (key: string) => void;
} {
  const reduceMotion = useReducedMotion() === true;
  const committedRef = useRef<FeedPresentation | null>(null);
  const [, rerender] = useReducer((count: number) => count + 1, 0);
  const base = committedRef.current;
  const presentation = derivePresentation({
    committed: base,
    items,
    preserveRowExit,
    reduceMotion,
    mountedKeys:
      preserveRowExit && !reduceMotion
        ? mountedKeysRef.current
        : NO_MOUNTED_KEYS,
  });
  useLayoutEffect(() => {
    if (committedRef.current === base) committedRef.current = presentation;
  }, [base, presentation]);
  const completeExit = useCallback((key: string) => {
    const committed = committedRef.current;
    if (committed === null) return;
    const next = withoutDepartingKey(committed, key);
    if (next === committed) return;
    committedRef.current = next;
    rerender();
  }, []);
  return { presented: presentation.items, completeExit };
}
