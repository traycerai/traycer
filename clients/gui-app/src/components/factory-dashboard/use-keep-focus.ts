import {
  useLayoutEffect,
  useRef,
  type FocusEvent,
  type RefObject,
} from "react";

interface KeepFocus {
  readonly onFocus: () => void;
  readonly onBlur: (event: FocusEvent<HTMLElement>) => void;
  /** For a part that draws without the root, after each draw of its own. */
  readonly restore: () => void;
}

/** The open tab in the row, or the one tab menu a phone has instead. */
export const OPEN_TAB_SELECTOR =
  '[role="tab"][aria-selected="true"], [data-dashboard-tab-menu]';

/**
 * A focused control can go away: a tab an agent removed, a name field that is
 * done, a tab in a row that folded. The browser then leaves the focus on the
 * page, and the open tab takes it. A person who left the dashboard themselves
 * is not called back.
 */
export function useKeepFocus(root: RefObject<HTMLElement | null>): KeepFocus {
  const inside = useRef(false);
  const restore = (): void => {
    if (!inside.current || document.activeElement !== document.body) return;
    root.current?.querySelector<HTMLElement>(OPEN_TAB_SELECTOR)?.focus();
  };
  useLayoutEffect(restore);
  return {
    restore,
    onFocus: () => {
      inside.current = true;
    },
    onBlur: (event) => {
      inside.current = event.currentTarget.contains(event.relatedTarget);
    },
  };
}
