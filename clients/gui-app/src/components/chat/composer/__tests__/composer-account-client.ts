/**
 * Stands in for `@/hooks/host/use-host-client-for-host-id` in suites that mount
 * the composer's submit hook with no host runtime: the hook reads only whose
 * account a Send is made as, and here that never changes.
 */
const CLIENT = { getRequestContextUserId: (): string => "user-composer" };

export function useHostClientForHostId(): typeof CLIENT {
  return CLIENT;
}
