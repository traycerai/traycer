import { useEffect, useEffectEvent } from "react";

/**
 * Re-asks a query when the window gains focus, however fresh its answer is.
 *
 * The window's own `focus` event, not TanStack's focus manager: that one
 * follows `visibilitychange`, which no browser or desktop window fires when
 * focus moves between two visible windows. `refetchOnWindowFocus` alone
 * therefore re-reads nothing on a plain return to the app.
 *
 * Pass the query's own `isEnabled` as `enabled`: a manual refetch ignores the
 * `enabled` option, so this is the only place a disabled query is refused.
 * `cancelRefetch: false` joins a fetch already in flight: several observers of
 * one cache entry, or the focus manager firing for the same return, send one
 * request.
 */
export function useRefetchQueryOnWindowFocus(args: {
  readonly enabled: boolean;
  readonly refetch: (options: {
    readonly cancelRefetch: boolean;
  }) => Promise<unknown>;
}): void {
  const onFocus = useEffectEvent(() => {
    if (!args.enabled) return;
    void args.refetch({ cancelRefetch: false });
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
