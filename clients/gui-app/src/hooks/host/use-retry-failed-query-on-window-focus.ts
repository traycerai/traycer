import { useRefetchQueryOnWindowFocus } from "@/hooks/host/use-refetch-query-on-window-focus";

/**
 * Re-asks a FAILED query when the window gains focus. For a query whose
 * failure disables an action behind a hint that says returning to the app
 * retries: without this the hint promises a retry nothing performs.
 *
 * A settled query is left alone, so this adds no request on the success path.
 */
export function useRetryFailedQueryOnWindowFocus(args: {
  readonly enabled: boolean;
  readonly isError: boolean;
  readonly refetch: (options: {
    readonly cancelRefetch: boolean;
  }) => Promise<unknown>;
}): void {
  useRefetchQueryOnWindowFocus({
    enabled: args.enabled && args.isError,
    refetch: args.refetch,
  });
}
