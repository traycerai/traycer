import { useCallback, useSyncExternalStore } from "react";
import * as setup from "./use-sandbox-setup-held";
import {
  notifyManager,
  queryOptions,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseQueryOptions,
  type UseQueryResult,
} from "@tanstack/react-query";
import type {
  SandboxListResponse,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import type { AuthService } from "@/lib/auth/auth-service";
import { useHostBinding } from "@/lib/host";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { sandboxFailureMessage } from "@/hooks/sandboxes/sandbox-failure-copy";
import { recordListedDestroys } from "@/stores/sandboxes/ended-sandbox-hosts-store";

const listReadStarts = new WeakMap<
  SandboxListResponse,
  { readonly sentAt: number; readonly sequence: number }
>();
export { sandboxListReadBoundary } from "./use-sandbox-setup-held";

/** The exact query answer carries its request's send time, never its arrival time. */
export function sandboxListReadSentAt(
  data: SandboxListResponse | null | undefined,
): number | null {
  return data === null || data === undefined
    ? null
    : (listReadStarts.get(data)?.sentAt ?? null);
}

export function sandboxListReadSequence(
  data: SandboxListResponse,
): number | null {
  return listReadStarts.get(data)?.sequence ?? null;
}

// React can batch both account changes into one render.
useAuthStore.subscribe((current, previous) => {
  if (current.contextMetadata?.userId !== previous.contextMetadata?.userId)
    setup.resetSandboxSetupOwner();
});

function sandboxRowAnswerUpdate(
  client: QueryClient,
  queryKey: readonly unknown[],
  row: SandboxSummary,
): {
  readonly previous: SandboxListResponse;
  readonly updatedAt: number;
} | null {
  const previous = client.getQueryData<SandboxListResponse | null>(queryKey);
  const state = client.getQueryState(queryKey);
  if (previous === undefined || previous === null || state === undefined)
    return null;
  const cached = previous.sandboxes.find((item) => item.id === row.id);
  if (cached === undefined || cached.lastTransitionAt > row.lastTransitionAt)
    return null;
  return { previous, updatedAt: state.dataUpdatedAt };
}

/**
 * Records the row a lifecycle verb's answer carried as the server's answer for
 * that sandbox, `destroyed` included: the row stays until the next list read
 * replaces the list, and that read does not contain it. Any list read already
 * in flight is cancelled first so a response sent before this answer cannot
 * land afterwards and put the older row back. A list that has not been read is
 * left alone, and so is a cached row the server moved on from since. The list's
 * read time is kept as it was, so this write neither marks the list freshly
 * read nor outranks a read that failed after it.
 */
export async function recordSandboxRowAnswer(
  client: QueryClient,
  queryKey: readonly unknown[],
  row: SandboxSummary,
  isCurrentAccount: () => boolean,
): Promise<void> {
  if (!isCurrentAccount()) return;
  if (sandboxRowAnswerUpdate(client, queryKey, row) === null) return;
  await client.cancelQueries({ queryKey, exact: true });
  if (!isCurrentAccount()) return;
  const current = sandboxRowAnswerUpdate(client, queryKey, row);
  if (current === null) return;
  const next: SandboxListResponse = {
    sandboxes: current.previous.sandboxes.map((item) =>
      item.id === row.id ? row : item,
    ),
  };
  const provenance = listReadStarts.get(current.previous);
  if (provenance !== undefined) listReadStarts.set(next, provenance);
  client.setQueryData(queryKey, next, { updatedAt: current.updatedAt });
}

export function sandboxListQueryOptions(
  auth: Pick<AuthService, "listSandboxes"> | null,
  userId: string | null,
  enabled: boolean,
) {
  if (auth === null) {
    return queryOptions<SandboxListResponse | null>({
      queryKey: sandboxQueryKeys.listMissing(),
      queryFn: () => Promise.resolve(null),
      enabled: false,
    });
  }
  return queryOptions<SandboxListResponse | null>({
    queryKey: sandboxQueryKeys.list(auth, userId),
    meta: signInReadMeta(userId, null),
    // The signal is read only after the answer, so an unmount lets the read finish.
    queryFn: async (context) => {
      const sentAt = Date.now();
      const { sequence, current } = setup.beginSandboxListRead(userId);
      const result = await auth.listSandboxes();
      if (context.signal.aborted || !current()) return null;
      if (result.kind === "ok") {
        listReadStarts.set(result.response, { sentAt, sequence });
        const owner = useAuthStore.getState().contextMetadata?.userId ?? null;
        if (userId === owner)
          setup.recordSetupRead(result.response.sandboxes, sequence);
        recordListedDestroys(result.response.sandboxes);
        return result.response;
      }
      // Thrown, never `{ sandboxes: [] }`: an empty list would read as "every
      // sandbox is gone", and the pickers and host list treat a missing
      // answer as unknown (they fail closed), which is the truth here.
      throw new Error(sandboxFailureMessage(result));
    },
    enabled,
    // The response identity owns its provenance, including identical-list refetches.
    structuralSharing: false,
    refetchOnWindowFocus: true,
  });
}

/** Whether this window may read the signed-in person's sandboxes. */
export function useSandboxReadsEnabled(): boolean {
  return useAuthStore((state) => state.status === "signed-in");
}

/**
 * `GET /api/sandboxes`: the signed-in user's sandboxes, which carry what the
 * host list does not - `burst`, shape, region and rate. Refreshed by the
 * directory's liveness tick (see `sandboxQueryKeys.list`).
 *
 * `data` is `undefined` until the first answer and stays at the last good
 * answer through a failed refetch; a surface that needs to know a sandbox is
 * NOT burst (every picker) must treat `undefined` as "not known", never as
 * "none are burst".
 */
export function useSandboxList(
  active: boolean | void,
): UseQueryResult<SandboxListResponse | null> {
  return useQuery(useSignedInSandboxList(active !== false));
}

/**
 * The list's current answer while `watching`, read from the cache with no
 * observer of its own: a caller re-renders on each answer only while it
 * watches, and the list never re-renders a caller that does not.
 */
export function useSandboxListAnswerWhile(
  watching: boolean,
): SandboxListResponse | null | undefined {
  const queryClient = useQueryClient();
  const cache = queryClient.getQueryCache();
  const { queryKey } = useSignedInSandboxList(true);
  const { queryHash } = queryClient.defaultQueryOptions({ queryKey });
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!watching) return () => undefined;
      const schedule = notifyManager.batchCalls(notify);
      return cache.subscribe((event) => {
        if (event.query.queryHash === queryHash) schedule();
      });
    },
    [cache, queryHash, watching],
  );
  return useSyncExternalStore(subscribe, () =>
    watching
      ? cache.get<SandboxListResponse | null>(queryHash)?.state.data
      : undefined,
  );
}

/** The list query of the window's signed-in person. */
function useSignedInSandboxList(active: boolean) {
  const binding = useHostBinding();
  const auth = binding === null ? null : binding.auth;
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const enabled = useSandboxReadsEnabled();
  return sandboxListQueryOptions(auth, userId, enabled && active);
}

/**
 * {@link useSandboxList} read through `select`. A caller that reads only
 * `data` re-renders when the selected value changes. The list itself is a
 * new object on every tick, so `select` needs to reuse equal results.
 */
export function useSandboxListSelection<T>(
  select: (list: SandboxListResponse | null) => T,
  refetchInterval: UseQueryOptions<
    SandboxListResponse | null,
    Error,
    T
  >["refetchInterval"],
): UseQueryResult<T> {
  return useQuery({
    ...useSignedInSandboxList(true),
    select,
    refetchInterval,
    refetchIntervalInBackground: false,
  });
}
