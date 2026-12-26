import { useCallback, useSyncExternalStore } from "react";
import { isMobileApp } from "@/lib/mobile-app";

/** Whether `element` holds anything, such as the dock under a phone's tile. */
export function useHasChildren(element: HTMLElement | null): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const observer = new MutationObserver(onChange);
      if (element !== null) observer.observe(element, { childList: true });
      return () => observer.disconnect();
    },
    [element],
  );
  return useSyncExternalStore(
    subscribe,
    () => element !== null && element.childElementCount > 0,
    () => false,
  );
}

/**
 * How much of a tile the keyboard covers, for a tile with something at its
 * foot: a terminal's key bar, or what its dock holds. iOS Safari overlays the
 * soft keyboard instead of resizing the page, so the covered strip is padded,
 * which lifts them to the visible bottom and shrinks the terminal through the
 * normal resize sync. Browser-only: the installed app also overlays (iOS
 * `resize: none`), but there the shell's safe-height tokens already subtract
 * `--keyboard-inset`, so padding here again would double it.
 */
export function coveredByBrowserKeyboard(
  hasFoot: boolean,
  keyboardInset: number,
): number {
  return hasFoot && !isMobileApp() ? keyboardInset : 0;
}
