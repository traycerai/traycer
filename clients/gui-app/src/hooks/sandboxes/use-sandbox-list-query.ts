import { useCallback, useMemo, useSyncExternalStore } from "react";
import {
  notifyManager,
  queryOptions,
  replaceEqualDeep,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseQueryOptions,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import type {
  SandboxListResponse,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import type { AuthService } from "@/lib/auth/auth-service";
import { useHostBinding } from "@/lib/host";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { signedInUserId } from "@/lib/sandboxes/sandbox-account-fence";
import { useAuthStore } from "@/stores/auth/auth-store";
import { clearOnAccountChange } from "@/stores/auth/clear-on-account-change";
import {
  currentViewerGeneration,
  subscribeViewerGeneration,
} from "@/stores/auth/viewer-generation";
import * as setup from "./use-sandbox-setup-held";
import { releaseAnsweredDestroysCoveredByList } from "@/hooks/sandboxes/record-answered-destroy-state";
import { sandboxFailureMessage } from "@/hooks/sandboxes/sandbox-failure-copy";
import { recordListedDestroys } from "@/stores/sandboxes/ended-sandbox-hosts-store";
import {
  forgetListedSandboxStates,
  recordListedSandboxState,
  recordListedSandboxStates,
} from "@/stores/sandboxes/listed-sandbox-states-store";
import { recordSandboxWakes } from "@/stores/sandboxes/woken-sandbox-store";

// A retry can resume after the account has changed and changed back.
// TanStack keeps this failure only until the next independent fetch.
const retryIsCurrent = new WeakMap<Error, () => boolean>();

const listReadStarts = new WeakMap<
  SandboxListResponse,
  { readonly sentAt: number; readonly sequence: number }
>();

/** The exact query answer carries its request's send time, never its arrival time. */
export function sandboxListReadSentAt(
  data: SandboxListResponse | null | undefined,
): number | null {
  return data === null || data === undefined
    ? null
    : (listReadStarts.get(data)?.sentAt ?? null);
}

export { sandboxListReadBoundary } from "@/hooks/sandboxes/record-answered-destroy-state";

export function sandboxListReadSequence(
  data: SandboxListResponse,
): number | null {
  return listReadStarts.get(data)?.sequence ?? null;
}

/** The state the account's cached list gives a sandbox; `null` if unlisted. */
export function listedSandboxState(
  client: QueryClient,
  binding: { readonly auth: AuthService } | null,
  sandboxId: string,
  userId: string | null,
): HostSandboxState | null {
  if (binding === null) return null;
  return (
    client
      .getQueryData<SandboxListResponse | null>(
        sandboxQueryKeys.list(binding.auth, userId),
      )
      ?.sandboxes.find((row) => row.id === sandboxId)?.state ?? null
  );
}

function sandboxRowAnswerUpdate(
  client: QueryClient,
  queryKey: readonly unknown[],
  row: SandboxSummary,
) {
  const query = client
    .getQueryCache()
    .find<SandboxListResponse | null>({ queryKey, exact: true });
  const previous = query?.state.data;
  if (!query || !previous) return null;
  const cached = previous.sandboxes.find((item) => item.id === row.id);
  if (cached === undefined || cached.lastTransitionAt > row.lastTransitionAt)
    return null;
  return { previous, query };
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
  // A row answer cannot clear a failed list read, even if both reads
  // finished in the same millisecond. Keep normal wake notifications otherwise.
  if (current.query.state.status === "error") {
    current.query.setState({ data: next });
  } else {
    client.setQueryData(queryKey, next, {
      updatedAt: current.query.state.dataUpdatedAt,
    });
  }
  recordSandboxWakes([row]);
  recordListedSandboxState(row);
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
    queryFn: async (context) => {
      clearOnAccountChange(setup.resetSandboxSetupOwner);
      const previous = context.client.getQueryState(
        context.queryKey,
      )?.fetchFailureReason;
      if (
        previous instanceof Error &&
        (userId !== signedInUserId() ||
          retryIsCurrent.get(previous)?.() === false)
      )
        return null;
      const sentAt = Date.now();
      const read = setup.beginSandboxListRead(userId);
      const result = await auth.listSandboxes().catch((error: unknown) => {
        // Even a non-Error rejection needs an identity for the retry fence.
        const failure =
          error instanceof Error
            ? error
            : new Error("Could not load sandboxes.", { cause: error });
        retryIsCurrent.set(failure, read.current);
        if (read.current()) forgetListedSandboxStates();
        throw failure;
      });
      // Consume the signal only after the shared request so the last
      // observer can unmount without cancelling the transport.
      const aborted = context.signal.aborted;
      if (!read.sameLifetime()) return null;
      // A cancelled transport can still deliver a response. Its send stamp
      // identifies delivery without granting the answer authority.
      if (result.kind === "ok") {
        listReadStarts.set(result.response, {
          sentAt,
          sequence: read.sequence,
        });
      }
      if (aborted || !read.current()) return null;
      if (result.kind === "ok") {
        if (userId === signedInUserId()) {
          const rows = result.response.sandboxes;
          releaseAnsweredDestroysCoveredByList(rows, read.sequence);
          setup.recordSetupRead(rows, read.sequence);
          if (read.current() && userId === signedInUserId()) {
            recordListedDestroys(rows);
            recordSandboxWakes(rows);
            recordListedSandboxStates(rows);
          }
        }
        return result.response;
      }
      // Thrown, never `{ sandboxes: [] }`: an empty list would read as "every
      // sandbox is gone", and the pickers and host list treat a missing
      // answer as unknown (they fail closed), which is the truth here.
      const failure = new Error(sandboxFailureMessage(result));
      retryIsCurrent.set(failure, read.current);
      forgetListedSandboxStates();
      throw failure;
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
  active: boolean | void | "history",
): UseQueryResult<SandboxListResponse | null> {
  return useQuery({
    ...useSignedInSandboxList(active !== false),
    ...(active === "history"
      ? {
          retry: false,
          refetchOnMount: false,
          refetchOnReconnect: false,
          refetchOnWindowFocus: false,
        }
      : {}),
  });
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

type SandboxListProjection<T> = (list: SandboxListResponse | null) => T;
type SandboxLookup = "hostId" | "id";

interface SandboxListScope {
  readonly auth: AuthService | null;
  readonly userId: string | null;
  readonly active: boolean;
}

function useSignedInListScope(active: boolean): SandboxListScope {
  const auth = useHostBinding()?.auth ?? null;
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  return { auth, userId, active };
}

/** Only this observer's projection can be shared. Every answer keeps its own read evidence. */
function useSandboxListProjection<T>(
  { auth, userId, active }: SandboxListScope,
  project: SandboxListProjection<T>,
): SandboxListProjection<T> {
  const viewer = useSyncExternalStore(
    subscribeViewerGeneration,
    currentViewerGeneration,
    currentViewerGeneration,
  );
  // Even a batched switch away and back must start with a fresh selection.
  const scope = useMemo(
    () => ({ auth, userId, viewer, active, project }),
    [auth, userId, viewer, active, project],
  );
  // Pass the whole scope so React Compiler cannot narrow this memo to project.
  return useMemo(() => sandboxListSelector(scope), [scope]);
}

function sandboxListSelector<T>({
  project,
}: SandboxListScope & {
  readonly viewer: number;
  readonly project: SandboxListProjection<T>;
}): SandboxListProjection<T> {
  let last: T | undefined;
  return (list) => {
    last = replaceEqualDeep(last, project(list));
    return last;
  };
}

export function useSandboxRowSelect(
  scope: SandboxListScope,
  field: SandboxLookup,
  id: string | null,
): SandboxListProjection<SandboxSummary | undefined> {
  const project = useCallback(
    (list: SandboxListResponse | null) =>
      id === null
        ? undefined
        : list?.sandboxes.find((row) => row[field] === id),
    [field, id],
  );
  return useSandboxListProjection(scope, project);
}

export function useSandboxRow(
  field: SandboxLookup,
  id: string | null,
  active: boolean,
): SandboxSummary | undefined {
  const scope = useSignedInListScope(active);
  const select = useSandboxRowSelect(scope, field, id);
  // Track data even with no target, or the observer listens to every fetch.
  return useQuery({ ...useSignedInSandboxList(active), select }).data;
}

interface SharedSandboxRows {
  readonly auth: AuthService | null;
  readonly userId: string | null;
  readonly viewer: number;
  readonly list: SandboxListResponse | null;
  readonly rows: readonly SandboxSummary[] | null;
}

let sharedRows: SharedSandboxRows | null = null;

/**
 * Every answer is a new list, and most rows in it are equal to the last ones.
 * The comparison that keeps their identity walks every row, so it runs once
 * for each answer and all readers of one account's list take its result.
 */
function sandboxRowsOf(
  auth: AuthService | null,
  userId: string | null,
  viewer: number,
  list: SandboxListResponse | null,
): readonly SandboxSummary[] | null {
  const last =
    sharedRows !== null &&
    sharedRows.auth === auth &&
    sharedRows.userId === userId &&
    sharedRows.viewer === viewer
      ? sharedRows
      : null;
  if (last !== null && last.list === list) return last.rows;
  const rows =
    list === null ? null : replaceEqualDeep(last?.rows, list.sandboxes);
  sharedRows = { auth, userId, viewer, list, rows };
  return rows;
}

export function useSandboxRows(): UseQueryResult<
  readonly SandboxSummary[] | null
> {
  const { auth, userId } = useSignedInListScope(true);
  const viewer = useSyncExternalStore(
    subscribeViewerGeneration,
    currentViewerGeneration,
    currentViewerGeneration,
  );
  const select = useCallback(
    (list: SandboxListResponse | null) =>
      sandboxRowsOf(auth, userId, viewer, list),
    [auth, userId, viewer],
  );
  return useQuery({ ...useSignedInSandboxList(true), select });
}

export function useSandboxHostListed(hostId: string): boolean {
  const { data } = useQuery({
    ...useSignedInSandboxList(true),
    select: (list) =>
      list?.sandboxes.some((row) => row.hostId === hostId) ?? false,
  });
  return data === true;
}

export function useSandboxListAnswered(): UseQueryResult<boolean> {
  return useQuery({ ...useSignedInSandboxList(true), select: () => true });
}
