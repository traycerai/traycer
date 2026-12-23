import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type RefObject,
} from "react";
import {
  focusMountedNotificationFeedRow,
  handleNotificationFeedKeyboardNavigation,
} from "@/lib/notifications/notification-feed-keyboard-navigation";

export interface NotificationFeedTraversal {
  readonly pendingFocusRef: RefObject<string | null>;
  readonly registerScroller: (
    scrollToFeedId: (feedId: string) => boolean,
  ) => () => void;
}

/**
 * Binds feed traversal (Up/Down/Home/End) to the notification center's shell.
 *
 * Attached natively rather than through a JSX `onKeyDown`: the shell is a
 * layout container, and hanging a key handler on it as a prop makes it a
 * static element with interactions - a genuine a11y smell for anything that
 * IS an interactive widget, and the wrong shape here, where the interactive
 * things are the rows the traversal moves focus between. Listening on the
 * element keeps the container inert in the accessibility tree while still
 * catching keys from anywhere inside the surface.
 *
 * `orderedIds` is the full feed (Needs you, Attention, Recent). A row the
 * window has not mounted is scrolled into it by the scroller that owns the
 * id, then focused from that window's layout effect via `pendingFocusRef`.
 */
export function useNotificationFeedKeyboardNavigation(
  shellRef: RefObject<HTMLDivElement | null>,
  orderedIds: readonly string[],
): NotificationFeedTraversal {
  const pendingFocusRef = useRef<string | null>(null);
  const orderedIdsRef = useRef(orderedIds);
  const scrollersRef = useRef(new Set<(feedId: string) => boolean>());
  const registerScroller = useCallback(
    (scrollToFeedId: (feedId: string) => boolean) => {
      const scrollers = scrollersRef.current;
      scrollers.add(scrollToFeedId);
      return () => {
        scrollers.delete(scrollToFeedId);
      };
    },
    [],
  );
  const focusFeedId = useCallback(
    (feedId: string) => {
      const shell = shellRef.current;
      if (shell !== null && focusMountedNotificationFeedRow(shell, feedId)) {
        pendingFocusRef.current = null;
        return;
      }
      // Set before scrolling: the virtualizer may flush the window
      // synchronously from the scroll event, and that layout focuses whatever
      // is pending.
      pendingFocusRef.current = feedId;
      for (const scroll of scrollersRef.current) {
        if (scroll(feedId)) return;
      }
      pendingFocusRef.current = null;
    },
    [shellRef],
  );
  const focusFeedIdRef = useRef(focusFeedId);
  useLayoutEffect(() => {
    orderedIdsRef.current = orderedIds;
    focusFeedIdRef.current = focusFeedId;
  }, [focusFeedId, orderedIds]);
  useEffect(() => {
    const shell = shellRef.current;
    if (shell === null) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      handleNotificationFeedKeyboardNavigation(
        shell,
        event,
        orderedIdsRef.current,
        (feedId) => focusFeedIdRef.current(feedId),
      );
    };
    shell.addEventListener("keydown", onKeyDown);
    return () => shell.removeEventListener("keydown", onKeyDown);
  }, [shellRef]);
  return { pendingFocusRef, registerScroller };
}
