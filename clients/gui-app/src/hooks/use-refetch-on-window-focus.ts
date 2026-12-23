import { useEffect, useEffectEvent } from "react";

/**
 * Re-reads whenever the window gains focus, even while the cached answer is
 * fresh, so an open Settings tab follows a change made in another window or on
 * another device. The window's own `focus` event, not TanStack's focus
 * manager: that one follows `visibilitychange`, which never fires when focus
 * moves between two visible windows.
 *
 * A plain refetch, never an invalidation: a reader that withholds an
 * invalidated answer keeps showing this one until the new answer replaces it.
 */
export function useRefetchOnWindowFocus(refetch: () => Promise<unknown>): void {
  const onFocus = useEffectEvent(() => {
    void refetch();
  });
  useEffect(() => {
    const listener = (): void => {
      onFocus();
    };
    window.addEventListener("focus", listener);
    return () => {
      window.removeEventListener("focus", listener);
    };
  }, []);
}
