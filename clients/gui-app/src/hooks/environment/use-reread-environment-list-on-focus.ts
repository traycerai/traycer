import {
  useQueryClient,
  type Query,
  type QueryClient,
} from "@tanstack/react-query";
import { useEffect } from "react";
import { hostQueryKeys } from "@/lib/query-keys";

const ENVIRONMENT_LIST_METHOD = "environment.list";

/**
 * The focus event each query client last re-read the list for. Every
 * mounted surface hears the same event, and the first one's read serves
 * them all.
 */
const rereadFocus = new WeakMap<QueryClient, Event>();

/**
 * Re-reads the environment list when the window gains focus, for where a new
 * task starts and the task list's environments, which every window reads
 * whether or not it draws the list. A team is made on the
 * dashboard, outside the app ("Create a team"), and a successful list never polls, so
 * a person coming back finds the new team only this way. One focus makes one
 * read however many surfaces listen, and a read still running is dropped for
 * it: that one left before whatever changed while the window was away. The window's own `focus`
 * event, not TanStack's focus manager, which never fires in the desktop
 * shell (see `useRetryFailedQueryOnWindowFocus`). `false` listens to
 * nothing.
 */
export function useRereadEnvironmentListOnFocus(enabled: boolean): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!enabled) return undefined;
    const listener = (event: Event): void => {
      if (rereadFocus.get(queryClient) === event) return;
      rereadFocus.set(queryClient, event);
      const filters = {
        predicate: (query: Query) =>
          hostQueryKeys.matchesMethodOnAnyHost(
            query.queryKey,
            ENVIRONMENT_LIST_METHOD,
          ),
      };
      // An invalidation cancels a running read only once the list has data;
      // a first read still running would be joined, so it is cancelled here.
      void queryClient.cancelQueries(filters);
      void queryClient.invalidateQueries(filters);
    };
    window.addEventListener("focus", listener);
    return () => {
      window.removeEventListener("focus", listener);
    };
  }, [enabled, queryClient]);
}
