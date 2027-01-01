import { useCallback, useSyncExternalStore } from "react";
import { ScopedRegisteredHosts } from "@/lib/host/scoped-registered-hosts";
import { listQueryRead, listOnMount, listOnFocus } from "@/lib/list-reads";
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { RegisteredHostList } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { AuthService } from "@/lib/auth/auth-service";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { useHostBinding } from "@/lib/host";
import { useAuthStore } from "@/stores/auth/auth-store";
import { authQueryKeys } from "@/lib/query-keys";

// Both observers share the directory's invalidation cadence. Refetch under
// the current auth era rather than seeding from the directory's response.
function registeredHostsQueryOptions(
  auth: AuthService | null,
  userId: string | null,
  enabled: boolean,
  pollMs: number | false,
) {
  if (auth === null) {
    // No host-runtime binding yet (auth still booting, or a surface rendered
    // outside the provider) — disable and hold an empty result rather than
    // throw, so host surfaces can render their signed-out state anywhere.
    return queryOptions<RegisteredHostList | null>({
      queryKey: authQueryKeys.registeredHostsMissing(),
      queryFn: () => Promise.resolve(null),
      enabled: false,
    });
  }
  return queryOptions<RegisteredHostList | null>({
    queryKey: authQueryKeys.registeredHosts(auth, userId),
    meta: {
      ...signInReadMeta(userId, null),
      listRead:
        pollMs === false
          ? "registry-query:user-action"
          : "registry-query:timer",
    },
    // An ambient reader: this query runs on a poll, on focus, and on mount,
    // never from inside an auth transition, so the live era IS the era it is
    // asking about. Read at call time rather than closed over, so a refetch
    // after a rotation asks under the era it is actually running in.
    queryFn: async ({ client, queryKey, meta }) => {
      const era = auth.currentAuthEra();
      const response = await auth.fetchRegisteredHosts(
        era,
        listQueryRead(client, queryKey, meta),
      );
      if (response === null && era.identity !== null) {
        // Same classification `buildDefaultRemoteFetcher` applies for the
        // directory: a refresh issued for a signed-in era can only read
        // `null` as the registry 401-ing a bearer that is still current — a
        // transient failure, not an answer. Committing it as data would
        // replace the cached host list with "no hosts", stripping registry
        // metadata (platform, update controls) from every scope reader until
        // a later poll succeeds. Throw so TanStack keeps the last successful
        // data and retries. A signed-out era's `null` stays data: that is the
        // authoritative empty state the panels render.
        throw new Error("Host registry refused a still-current credential.");
      }
      if (response === null) return null;
      const view = auth.nativeHostListings?.directoryFor?.(response);
      return view ? new ScopedRegisteredHosts(response, view) : response;
    },
    enabled,
    refetchInterval: enabled ? pollMs : false,
    refetchOnMount: listOnMount,
    refetchOnWindowFocus: listOnFocus,
  });
}

/**
 * Fetches the signed-in user's host registry + live status via `AuthService`
 * (`GET /api/v3/hosts`). Disabled while signed-out or before the host runtime
 * binding is ready. Status is rendered as a pure function of the returned DTO
 * (see `my-hosts-model.ts`).
 *
 * Settings panels need names and policy even when they show no liveness.
 * This read adds no polling interval.
 */
export function useRegisteredHosts(): UseQueryResult<RegisteredHostList | null> {
  const binding = useHostBinding();
  const auth = binding === null ? null : binding.auth;
  const signedIn = useAuthStore((s) => s.status === "signed-in");
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const client = useQueryClient();
  const options = registeredHostsQueryOptions(auth, userId, signedIn, false);
  const native = auth?.nativeHostListings?.directoryFor !== undefined;
  const directory = binding?.directory;
  useSyncExternalStore(
    useCallback(
      (notify) => {
        if (!native || !directory) return () => undefined;
        const stop = directory.onChange(notify);
        return () => stop.dispose();
      },
      [directory, native],
    ),
    () => {
      const cached = client.getQueryData(options.queryKey);
      return cached instanceof ScopedRegisteredHosts ? cached.snapshot() : null;
    },
  );
  return useQuery({
    ...options,
    select: (data) =>
      data instanceof ScopedRegisteredHosts ? data.snapshot() : data,
  });
}

/**
 * Mark a surface that displays host liveness. It adds no interval of its own.
 * Read the data through useHostScope or useRegisteredHosts so there is one
 * cache entry.
 */
export function useRegisteredHostsPollLiveness(): void {
  const binding = useHostBinding();
  const auth = binding === null ? null : binding.auth;
  const signedIn = useAuthStore((s) => s.status === "signed-in");
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  // The directory poll invalidates this key so the query checks its own
  // credentials. Both observers also refetch stale data on focus.
  useQuery(registeredHostsQueryOptions(auth, userId, signedIn, false));
}
