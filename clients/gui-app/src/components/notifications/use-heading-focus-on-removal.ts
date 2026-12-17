import { useLayoutEffect, type RefObject } from "react";

/**
 * When the row `ref` holds is removed while focus is inside it, hands focus to
 * the notification center's heading, where a keyboard open lands, so Up and
 * Down still reach the feed. Not when the center itself is closing, which
 * takes its heading with it, nor when focus has already moved elsewhere.
 */
export function useHeadingFocusOnRemoval(
  ref: RefObject<HTMLElement | null>,
): void {
  useLayoutEffect(() => {
    const element = ref.current;
    return () => {
      if (element === null || !element.contains(document.activeElement))
        return;
      const heading = element
        .closest("[data-notification-center]")
        ?.querySelector<HTMLElement>("[data-notification-center-heading]");
      // Once the removal is committed: by then a closing center has taken the
      // heading out, and focus that moved elsewhere is left where it went.
      queueMicrotask(() => {
        if (
          heading?.isConnected === true &&
          document.activeElement === document.body
        )
          heading.focus();
      });
    };
  }, [ref]);
}
