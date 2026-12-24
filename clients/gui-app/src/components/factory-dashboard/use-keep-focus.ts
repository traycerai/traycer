import {
  useLayoutEffect,
  useRef,
  type FocusEvent,
  type RefObject,
} from "react";

interface KeepFocus {
  readonly onFocus: () => void;
  readonly onBlur: (event: FocusEvent<HTMLElement>) => void;
}

/**
 * A focused control can go away: a tab an agent removed, a name field that is
 * done. The browser then leaves the focus on the page, and the open tab takes
 * it. A person who left the dashboard themselves is not called back.
 */
export function useKeepFocus(root: RefObject<HTMLElement | null>): KeepFocus {
  const inside = useRef(false);
  useLayoutEffect(() => {
    if (!inside.current || document.activeElement !== document.body) return;
    root.current
      ?.querySelector<HTMLElement>(
        '[role="tab"][aria-selected="true"], [data-dashboard-tab-menu]',
      )
      ?.focus();
  });
  return {
    onFocus: () => {
      inside.current = true;
    },
    onBlur: (event) => {
      inside.current = event.currentTarget.contains(event.relatedTarget);
    },
  };
}
