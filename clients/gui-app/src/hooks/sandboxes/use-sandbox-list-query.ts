import {
  listActivity,
  listQueryRead,
  noteListJoin,
  listOnMount,
  listOnFocus,
  withListTrigger,
} from "@/lib/list-reads";
import type { ListRead } from "@traycer/protocol/common/list-read";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import {
  CancelledError,
  notifyManager,
  queryOptions,
  replaceEqualDeep,
  useQuery,
  useQueryClient,
  type FetchQueryOptions,
  type QueryClient,
  type QueryKey,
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
import {
  markSignInReadReplacement,
  signInReadMeta,
} from "@/lib/auth/sign-in-moves";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { signedInUserId } from "@/lib/sandboxes/sandbox-account-fence";
import { useAuthStore } from "@/stores/auth/auth-store";
import { clearOnAccountChange } from "@/stores/auth/clear-on-account-change";
import {
  currentViewerGeneration,
  subscribeViewerGeneration,
} from "@/stores/auth/viewer-generation";
import * as setup from "./use-sandbox-setup-held";
import { readCheckedSandboxList } from "./checked-sandbox-list";
import {
  releaseAnsweredDestroyCoveredByRow,
  releaseAnsweredDestroysCoveredByList,
  sandboxListReadBoundary,
} from "@/hooks/sandboxes/record-answered-destroy-state";
import { sandboxFailureMessage } from "@/hooks/sandboxes/sandbox-failure-copy";
import type { SandboxEnd } from "@/lib/sandboxes/sandbox-status-row";
import { recordListedDestroys } from "@/stores/sandboxes/ended-sandbox-hosts-store";
import {
  forgetListedSandboxStates,
  recordListedSandboxState,
  recordListedSandboxStates,
} from "@/stores/sandboxes/listed-sandbox-states-store";
import { recordSandboxWakes } from "@/stores/sandboxes/woken-sandbox-store";

// A retry can resume after the account has changed and changed back.
// TanStack keeps this failure only until the next independent fetch.
const retryGuard = new WeakMap<
  Error,
  {
    readonly sequence: number;
    current: () => boolean;
    retire?: () => Promise<SandboxListResponse | null> | null;
  }
>();

export function sandboxListFailureSequence(error: unknown): number | null {
  return error instanceof Error
    ? (retryGuard.get(error)?.sequence ?? null)
    : null;
}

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

export { sandboxListReadBoundary };

export function sandboxListReadSequence(
  data: SandboxListResponse,
): number | null {
  return listReadStarts.get(data)?.sequence ?? null;
}

// A cancelled query can resolve with the previous data. Track dispatch on
// the retryer's promise, shared by all joiners, independently of that data.
type DispatchListener = (sequence: number) => void;
const dispatched = new WeakMap<Promise<unknown>, number>();
const following = new WeakMap<Promise<unknown>, Set<DispatchListener>>();

function cachedSandboxQuery<T>(client: QueryClient, queryKey: QueryKey) {
  const { queryHash } = client.defaultQueryOptions({ queryKey });
  return client.getQueryCache().get<T>(queryHash);
}

function recordDispatch(
  request: Promise<unknown> | undefined,
  sequence: number,
): void {
  if (!request || (dispatched.get(request) ?? 0) >= sequence) return;
  dispatched.set(request, sequence);
  following.get(request)?.forEach((listener) => listener(sequence));
}

/** Follow immediately after fetchQuery. Report an existing dispatch on join
 * and any later dispatch (a paused read resuming or the row's list fallback). */
export function followSandboxDispatch(
  client: QueryClient,
  queryKey: QueryKey,
  listener: DispatchListener,
): () => void {
  const request = cachedSandboxQuery(client, queryKey)?.promise;
  if (!request) return () => {};
  const listeners = following.get(request) ?? new Set<DispatchListener>();
  following.set(request, listeners);
  listeners.add(listener);
  const started = dispatched.get(request);
  if (started !== undefined) listener(started);
  return () => {
    listeners.delete(listener);
  };
}

interface RetiredRead {
  current: () => boolean;
  replacement: Promise<SandboxListResponse | null> | undefined;
}
const retiredReads = new WeakMap<Promise<unknown>, RetiredRead>();

/** A one-shot press needs an observation, even when TanStack resolves a
 * reverted fetch with stale data. Follow only its own credential retirement,
 * never an explicit cancellation, a newer request or a changed sign-in. */
export async function readSandboxListForPress(
  client: QueryClient,
  auth: AuthService | undefined,
  read: () => Promise<unknown>,
): Promise<void> {
  if (!auth) {
    await read();
    return;
  }
  const userId = signedInUserId();
  const chosen = auth.chosenSignIn();
  const current = () =>
    signedInUserId() === userId && auth.signInCurrent(chosen);
  const result = read();
  const key = sandboxQueryKeys.list(auth, userId);
  const pending = cachedSandboxQuery(client, key)?.promise;
  if (!pending) {
    await result;
    return;
  }
  try {
    await result;
  } catch (error) {
    // Without an earlier answer the same revert rejects instead.
    if (!retiredReads.has(pending)) throw error;
  }
  const retired = retiredReads.get(pending);
  if (!retired || !current()) return;
  const follow = async () => {
    if (retired.replacement) await retired.replacement;
    else if (
      retired.current() &&
      cachedSandboxQuery(client, key)?.promise === pending &&
      auth.beginSandboxListQuery(userId)?.current()
    )
      await read();
  };
  await follow().catch((error: unknown) => {
    if (current() && !(error instanceof CancelledError)) throw error;
  });
}

export function sandboxListReadAfter(
  client: QueryClient,
  queryKey: QueryKey,
  boundary: number,
): Promise<unknown> | null {
  const query = cachedSandboxQuery<SandboxListResponse | null>(
    client,
    queryKey,
  );
  if (!query) return null;
  const { fetchStatus, status, data, isInvalidated } = query.state;
  if (fetchStatus !== "idle") {
    const pending = query.promise;
    if (!pending || (dispatched.get(pending) ?? 0) <= boundary) return null;
    listActivity.count("chat-lifecycle:reconcile", "join", 1);
    return pending;
  }
  if (
    status === "success" &&
    !isInvalidated &&
    data &&
    (sandboxListReadSequence(data) ?? 0) > boundary
  ) {
    listActivity.count("chat-lifecycle:reconcile", "cache", 1);
    return Promise.resolve(data);
  }
  return null;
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

function observeSandboxList(
  userId: string | null,
  response: SandboxListResponse,
  sequence: number,
  current: () => boolean,
) {
  if (userId !== signedInUserId()) return;
  setup.recordSetupRead(response.sandboxes, sequence);
  if (!current() || userId !== signedInUserId()) return;
  const rows = setup.latestSandboxRows(response.sandboxes);
  releaseAnsweredDestroysCoveredByList(rows, sequence);
  recordListedDestroys(rows);
  recordSandboxWakes(rows);
  recordListedSandboxStates(rows);
}

/**
 * A reverted fetch resolves its initiator with the old cache entry. Keep
 * that entry for observers, but never use it to prove a row is absent.
 * A joined read can predate this call, so compare against the observation
 * already in the cache, not the start of the latest request.
 */
export async function fetchSandboxListObservation(
  client: QueryClient,
  options: FetchQueryOptions<SandboxListResponse | null>,
): Promise<SandboxListResponse | null> {
  const previous = client.getQueryData<SandboxListResponse | null>(
    options.queryKey,
  );
  const sequence = previous && sandboxListReadSequence(previous);
  const answer = await client.fetchQuery({ ...options, staleTime: 0 });
  if (answer && previous && sandboxListReadSequence(answer) === sequence)
    return null;
  return answer;
}

export function sandboxListQueryOptions(
  auth:
    | (Pick<AuthService, "listSandboxes"> &
        Partial<Pick<AuthService, "beginSandboxListQuery">>)
    | null,
  userId: string | null,
  enabled: boolean,
  source: ListRead | void,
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
    meta: { ...signInReadMeta(userId, null), listRead: source },
    queryFn: async function fetchList(
      context,
    ): Promise<SandboxListResponse | null> {
      clearOnAccountChange(setup.resetSandboxSetupOwner);
      const query = cachedSandboxQuery<SandboxListResponse | null>(
        context.client,
        context.queryKey,
      );
      const previous = query?.state.fetchFailureReason;
      if (previous instanceof Error) {
        const guard = retryGuard.get(previous);
        if (userId !== signedInUserId()) return null;
        if (guard && !guard.current()) return guard.retire?.() ?? null;
      }
      const sentAt = Date.now();
      const read = setup.beginSandboxListRead(userId);
      const pending = query?.promise;
      recordDispatch(pending, read.sequence);
      const attribution = listQueryRead(
        context.client,
        context.queryKey,
        context.meta,
      );
      const session = auth.beginSandboxListQuery?.(userId);
      const authority = () =>
        read.current() &&
        (!session || (userId === signedInUserId() && session.current()));
      // TanStack treats accessing context.signal as opting into cancellation on
      // unmount. Observe explicit cancellation and replacement through the
      // pending query until both the check and any recovery have finished.
      const pendingHere = () =>
        query !== undefined &&
        query.promise === pending &&
        query.state.fetchStatus !== "idle" &&
        context.client.getQueryCache().get(query.queryHash) === query;
      const current = () =>
        authority() && (!session || !query || pendingHere());
      function retire() {
        if (
          !query ||
          !session ||
          !read.current() ||
          userId !== signedInUserId() ||
          session.current() ||
          !pendingHere()
        )
          return null;
        const retired: RetiredRead = {
          current: read.current,
          replacement: undefined,
        };
        if (pending) retiredReads.set(pending, retired);
        // Keep the shared promise pending for every waiter, including callers
        // of refetch and invalidateQueries. Each new attempt requires another
        // credential advance within the original sign-in.
        if (
          session.rotated() &&
          query.isActive() &&
          auth?.beginSandboxListQuery?.(userId)?.current()
        ) {
          // A press can still observe a rejection even if refetch swallows it.
          retired.replacement = pending;
          // A retry waking from backoff must leave the old failure guard behind.
          if (query.state.fetchFailureReason !== null)
            query.setState({ fetchFailureCount: 0, fetchFailureReason: null });
          markSignInReadReplacement(context.client, query.queryHash);
          return withListTrigger(context.client, "account-refresh:retry", () =>
            fetchList(context),
          );
        }
        // Resolving null would advance freshness and stop a row-driven poll.
        const invalidated = query.state.isInvalidated;
        void query.cancel({ revert: true });
        if (invalidated) query.invalidate();
        return null;
      }
      const request = session
        ? readCheckedSandboxList(session, attribution, current, read.sequence)
        : auth.listSandboxes(attribution);
      const result = await request.catch((error: unknown) => {
        if (session && !current()) return null;
        // A reused rejection must not overwrite an earlier dispatch or guard.
        const failure =
          error instanceof Error && !retryGuard.has(error)
            ? error
            : new Error("Could not load sandboxes.", { cause: error });
        retryGuard.set(failure, {
          sequence: read.sequence,
          current: authority,
          retire,
        });
        if (authority()) forgetListedSandboxStates();
        throw failure;
      });
      function deliver() {
        if (!result) return retire();
        const discard = () => {
          if ("discard" in result) result.discard();
          if (result.kind === "ok")
            listActivity.count(attribution, "discard", 1);
          return retire();
        };
        if (!read.sameLifetime()) return discard();
        // A cancelled transport can still deliver a response. Its send stamp
        // identifies delivery without granting the answer authority.
        if (result.kind === "ok") {
          listReadStarts.set(result.response, {
            sentAt,
            sequence: read.sequence,
          });
        }
        // A stale candidate can still start a replacement. Reading the signal
        // before that decision would let unmount cancel the shared request.
        if (!current() || context.signal.aborted) return discard();
        if (result.kind === "ok") {
          if ("commit" in result) result.commit();
          observeSandboxList(userId, result.response, read.sequence, current);
          return result.response;
        }
        // Thrown, never `{ sandboxes: [] }`: an empty list would read as "every
        // sandbox is gone", and the pickers and host list treat a missing
        // answer as unknown (they fail closed), which is the truth here.
        const failure = new Error(sandboxFailureMessage(result));
        retryGuard.set(failure, {
          sequence: read.sequence,
          current: read.current,
        });
        forgetListedSandboxStates();
        throw failure;
      }
      return deliver();
    },
    enabled,
    // The response identity owns its provenance, including identical-list refetches.
    structuralSharing: false,
    refetchOnMount: listOnMount,
    refetchOnWindowFocus: listOnFocus,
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
function useSignedInSandboxList(active: boolean, source: ListRead | void) {
  const binding = useHostBinding();
  const auth = binding === null ? null : binding.auth;
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const enabled = useSandboxReadsEnabled();
  return sandboxListQueryOptions(auth, userId, enabled && active, source);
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
  source: ListRead | void,
): UseQueryResult<T> {
  return useQuery({
    ...useSignedInSandboxList(true, source),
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

export type SandboxRowReadAuth = Pick<AuthService, "listSandboxes"> &
  Partial<Pick<AuthService, "getSandbox">>;

export interface SandboxSingleRowAnswer {
  readonly kind: "row" | "list";
  readonly row: SandboxSummary | null;
  readonly sentAt: number | null;
  readonly sequence: number | null;
}

const latestObservedRowBySandbox = new Map<
  string,
  { readonly row: SandboxSummary; readonly sequence: number }
>();

function clearSandboxRowCatchUp(): void {
  latestObservedRowBySandbox.clear();
}

function listDiffersFromRow(
  listData: SandboxListResponse | null | undefined,
  row: SandboxSummary,
  rowSequence: number,
): boolean {
  if (listData === null || listData === undefined) return true;
  const listSeq = sandboxListReadSequence(listData);
  if (listSeq !== null && listSeq > rowSequence) return false;
  const listed = listData.sandboxes.find((item) => item.id === row.id);
  if (row.state === "destroyed") return listed !== undefined;
  return listed?.state !== row.state;
}

interface SandboxListCatchUpInput {
  readonly client: QueryClient;
  readonly auth: Pick<AuthService, "listSandboxes">;
  readonly userId: string | null;
  readonly row: SandboxSummary;
  readonly sequence: number;
  readonly sameLifetime: () => boolean;
}

/**
 * Refreshes the cached sandbox list in the background when a one-row answer
 * observes a state change, at most one list request per sandbox at a time.
 */
function scheduleSandboxListCatchUp(input: SandboxListCatchUpInput): void {
  const { client, auth, userId, row, sequence } = input;
  const rowKey = `${userId ?? ""}\0${row.id}`;
  const pending = latestObservedRowBySandbox.get(rowKey);
  if (pending !== undefined) {
    if (sequence > pending.sequence)
      latestObservedRowBySandbox.set(rowKey, { row, sequence });
    return;
  }
  const listOptions = sandboxListQueryOptions(auth, userId, true);
  const listQuery = client.getQueryCache().find<SandboxListResponse | null>({
    queryKey: listOptions.queryKey,
    exact: true,
  });
  if (
    listQuery === undefined ||
    (listQuery.state.data === undefined && listQuery.getObserversCount() === 0)
  )
    return;
  if (!listDiffersFromRow(listQuery.state.data, row, sequence)) return;
  latestObservedRowBySandbox.set(rowKey, { row, sequence });
  void runSandboxListCatchUp(rowKey, input);
}

async function runSandboxListCatchUp(
  rowKey: string,
  input: SandboxListCatchUpInput,
): Promise<void> {
  const { client, auth, userId, sameLifetime } = input;
  const listOptions = sandboxListQueryOptions(
    auth,
    userId,
    true,
    "sandbox-row:mismatch",
  );
  try {
    for (let pass = 0; pass < 2; pass += 1) {
      if (!sameLifetime() || userId !== signedInUserId()) return;
      const current = latestObservedRowBySandbox.get(rowKey);
      const query = client.getQueryCache().find<SandboxListResponse | null>({
        queryKey: listOptions.queryKey,
        exact: true,
      });
      if (
        current === undefined ||
        query === undefined ||
        !listDiffersFromRow(query.state.data, current.row, current.sequence)
      )
        return;
      noteListJoin(client, listOptions.queryKey, "sandbox-row:mismatch");
      const ok = await fetchSandboxListObservation(client, {
        ...listOptions,
        retry: false,
      }).then(
        () => true,
        () => false,
      );
      if (!ok) return;
    }
  } finally {
    if (sameLifetime()) latestObservedRowBySandbox.delete(rowKey);
  }
}

function listAnswerForSandbox(
  sandboxId: string | null,
  listData: SandboxListResponse,
  sequence: number | null,
  readListSentAt: (
    data: SandboxListResponse | null | undefined,
  ) => number | null,
): SandboxSingleRowAnswer {
  return {
    kind: "list",
    row:
      sandboxId === null
        ? null
        : (listData.sandboxes.find((item) => item.id === sandboxId) ?? null),
    sentAt: readListSentAt(listData),
    sequence,
  };
}

export function selectNewestSandboxRowAnswer(
  sandboxId: string | null,
  rowAnswer: SandboxSingleRowAnswer | null | undefined,
  listData: SandboxListResponse | null | undefined,
  readListSentAt: (
    data: SandboxListResponse | null | undefined,
  ) => number | null,
): SandboxSingleRowAnswer | null {
  const listSeq =
    listData === null || listData === undefined
      ? null
      : sandboxListReadSequence(listData);
  if (rowAnswer?.kind === "row") {
    const newerList =
      listData !== null &&
      listData !== undefined &&
      listSeq !== null &&
      rowAnswer.sequence !== null &&
      listSeq > rowAnswer.sequence;
    return newerList
      ? listAnswerForSandbox(sandboxId, listData, listSeq, readListSentAt)
      : rowAnswer;
  }
  if (listData !== null && listData !== undefined) {
    return listAnswerForSandbox(sandboxId, listData, listSeq, readListSentAt);
  }
  return rowAnswer ?? null;
}

interface SingleSandboxRowFetchInput {
  readonly request: Promise<unknown> | undefined;
  readonly client: QueryClient;
  readonly auth: SandboxRowReadAuth;
  readonly userId: string | null;
  readonly sandboxId: string;
  readonly signal: AbortSignal;
}

type RowTarget = Pick<
  SingleSandboxRowFetchInput,
  "client" | "auth" | "userId" | "sandboxId"
>;

function applySingleSandboxRowAnswer(
  input: RowTarget,
  source: "ordinary" | "probe",
  row: SandboxSummary,
  read: RowProbe["read"],
): boolean {
  const { client, auth, userId, sandboxId } = input;
  if (!setup.recordSetupRowRead(row, read.sequence)) return false;
  if (!read.current() || userId !== signedInUserId()) return false;
  releaseAnsweredDestroyCoveredByRow(row, read.sequence);
  recordListedDestroys([row]);
  if (row.state === "destroyed") {
    const end: SandboxEnd = {
      cause: row.operation?.cause ?? "unknown",
      actor: row.operation?.actor ?? null,
      idleMinutes: row.idleMinutes,
    };
    client.setQueryData<SandboxEnd | null>(
      sandboxQueryKeys.end(auth, userId, sandboxId),
      () => end,
    );
  }
  recordSandboxWakes([row]);
  recordListedSandboxState(row);
  if (source === "probe") return true;
  scheduleSandboxListCatchUp({
    client,
    auth,
    userId,
    row,
    sequence: read.sequence,
    sameLifetime: read.sameLifetime,
  });
  return true;
}

interface RowProbe {
  readonly read: {
    readonly sequence: number;
    readonly sameLifetime: () => boolean;
    readonly current: () => boolean;
  };
  readonly sentAt: number;
  readonly result: Promise<SandboxSummary | null>;
}

const probes = new WeakMap<QueryClient, Map<string, RowProbe>>();

function startOrJoinProbe(
  { client, sandboxId, userId }: RowTarget,
  queryHash: string,
  getSandbox: AuthService["getSandbox"],
) {
  const active = probes.get(client) ?? new Map<string, RowProbe>();
  probes.set(client, active);
  const pending = active.get(queryHash);
  if (pending?.read.current()) return pending;
  const probe: RowProbe = {
    read: setup.beginSandboxRowRead(userId, sandboxId),
    sentAt: Date.now(),
    result: getSandbox(sandboxId)
      .then((reply) => (reply.kind === "ok" ? reply.sandbox : null))
      .catch(() => null)
      .finally(() => {
        if (active.get(queryHash) === probe) active.delete(queryHash);
      }),
  };
  active.set(queryHash, probe);
  return probe;
}

/** A probe shares only other probes. An ordinary read can always start,
 * superseding the probe through beginSandboxRowRead, including on failure.
 * Never give a failed probe a cache entry or an ordinary query's retryer. */
export async function probeSandboxRow(
  target: RowTarget & {
    readonly hostId: string;
    readonly current: () => boolean;
  },
  onDispatch: (sequence: number) => void,
): Promise<SandboxSingleRowAnswer | null> {
  const { client, auth, userId, sandboxId, hostId } = target;
  if (!auth.getSandbox || userId !== signedInUserId() || !target.current())
    return null;
  const key = sandboxQueryKeys.row(auth, userId, sandboxId);
  const { queryHash } = client.defaultQueryOptions({ queryKey: key });
  const { read, sentAt, result } = startOrJoinProbe(
    target,
    queryHash,
    auth.getSandbox.bind(auth),
  );
  onDispatch(read.sequence);
  const reply = await result;
  if (
    !read.current() ||
    !target.current() ||
    userId !== signedInUserId() ||
    reply === null ||
    reply.id !== sandboxId ||
    reply.hostId !== hostId
  )
    return null;
  const answer: SandboxSingleRowAnswer = {
    kind: "row",
    row: reply,
    sentAt,
    sequence: read.sequence,
  };
  if (!isLatestSandboxRow(target, answer)) return null;
  const cached = client.getQueryData<SandboxSingleRowAnswer | null>(key);
  if (cached?.sequence === read.sequence) return cached;
  if (!applySingleSandboxRowAnswer(target, "probe", reply, read)) return null;
  if (!read.current() || !target.current()) return null;
  client.setQueryData(key, answer);
  return answer;
}

export function isLatestSandboxRow(
  target: RowTarget,
  answer: SandboxSingleRowAnswer,
) {
  const { client, auth, userId, sandboxId } = target;
  const cached = client.getQueryData<SandboxSingleRowAnswer | null>(
    sandboxQueryKeys.row(auth, userId, sandboxId),
  );
  if ((cached?.sequence ?? -1) > (answer.sequence ?? -1)) return false;
  const list = client.getQueryData<SandboxListResponse | null>(
    sandboxQueryKeys.list(auth, userId),
  );
  return (
    selectNewestSandboxRowAnswer(
      sandboxId,
      answer,
      list,
      sandboxListReadSentAt,
    ) === answer
  );
}

async function tryReadSingleSandboxRow(
  input: SingleSandboxRowFetchInput,
  sameLifetime: () => boolean,
): Promise<SandboxSingleRowAnswer | "fallback" | null> {
  const { auth, userId, sandboxId, signal } = input;
  if (typeof auth.getSandbox !== "function") return "fallback";
  const sentAt = Date.now();
  const read = setup.beginSandboxRowRead(userId, sandboxId);
  recordDispatch(input.request, read.sequence);
  const result = await auth.getSandbox(sandboxId).catch((): null => null);
  if (
    !sameLifetime() ||
    !read.sameLifetime() ||
    (userId !== null && userId !== signedInUserId())
  )
    return null;
  if (
    result === null ||
    result.kind !== "ok" ||
    result.sandbox.id !== sandboxId
  )
    return "fallback";
  if (signal.aborted || !read.current()) return null;
  if (userId === signedInUserId()) {
    applySingleSandboxRowAnswer(input, "ordinary", result.sandbox, read);
  }
  return {
    kind: "row",
    row: result.sandbox,
    sentAt,
    sequence: read.sequence,
  };
}

async function fallbackSandboxRowFromList(
  input: SingleSandboxRowFetchInput,
  listBoundaryBefore: number,
  sameLifetime: () => boolean,
): Promise<SandboxSingleRowAnswer | null> {
  const { client, auth, userId, sandboxId, signal } = input;
  const isAborted = (): boolean => signal.aborted;
  const outOfAccount = (): boolean =>
    !sameLifetime() || (userId !== null && userId !== signedInUserId());
  if (isAborted() || outOfAccount()) return null;
  const listOptions = sandboxListQueryOptions(
    auth,
    userId,
    true,
    "sandbox-row:retry",
  );
  const cached = client.getQueryData<SandboxListResponse | null>(
    listOptions.queryKey,
  );
  const cachedSeq =
    cached === null || cached === undefined
      ? null
      : sandboxListReadSequence(cached);
  if (
    cached !== null &&
    cached !== undefined &&
    cachedSeq !== null &&
    cachedSeq > listBoundaryBefore
  ) {
    listActivity.count("sandbox-row:retry", "cache", 1);
    return listAnswerForSandbox(
      sandboxId,
      cached,
      cachedSeq,
      sandboxListReadSentAt,
    );
  }
  // A claim replaces a pre-claim poll. Its fallback must also replace the
  // old list request, or the new read could join it and never see the claim.
  const onAbort = (): void => {
    void client.cancelQueries({ queryKey: listOptions.queryKey, exact: true });
  };
  signal.addEventListener("abort", onAbort, { once: true });
  noteListJoin(client, listOptions.queryKey, "sandbox-row:retry");
  const list = fetchSandboxListObservation(client, {
    ...listOptions,
    retry: false,
  });
  const stop = followSandboxDispatch(client, listOptions.queryKey, (sequence) =>
    recordDispatch(input.request, sequence),
  );
  try {
    const response = await list;
    if (isAborted() || outOfAccount() || response === null) return null;
    return listAnswerForSandbox(
      sandboxId,
      response,
      sandboxListReadSequence(response),
      sandboxListReadSentAt,
    );
  } finally {
    stop();
    signal.removeEventListener("abort", onAbort);
  }
}

export function sandboxRowQueryOptions(
  auth: SandboxRowReadAuth | null,
  userId: string | null,
  sandboxId: string | null,
  enabled: boolean,
) {
  if (auth === null || sandboxId === null || sandboxId === "") {
    return queryOptions<SandboxSingleRowAnswer | null>({
      queryKey: sandboxQueryKeys.rowMissing(),
      queryFn: () => Promise.resolve(null),
      enabled: false,
    });
  }
  return queryOptions<SandboxSingleRowAnswer | null>({
    queryKey: sandboxQueryKeys.row(auth, userId, sandboxId),
    meta: signInReadMeta(userId, null),
    queryFn: async (context) => {
      clearOnAccountChange(setup.resetSandboxSetupOwner);
      clearOnAccountChange(clearSandboxRowCatchUp);
      if (userId !== null && userId !== signedInUserId()) return null;
      const sameLifetime = setup.captureSandboxSetupLifetime();
      const listBoundaryBefore = sandboxListReadBoundary();
      const fetchInput: SingleSandboxRowFetchInput = {
        request: cachedSandboxQuery(context.client, context.queryKey)?.promise,
        client: context.client,
        auth,
        userId,
        sandboxId,
        signal: context.signal,
      };
      const direct = await tryReadSingleSandboxRow(fetchInput, sameLifetime);
      if (direct !== "fallback") return direct;
      return fallbackSandboxRowFromList(
        fetchInput,
        listBoundaryBefore,
        sameLifetime,
      );
    },
    enabled,
    retry: false,
    structuralSharing: false,
    refetchOnWindowFocus: false,
  });
}

/**
 * `GET /api/sandboxes/:id` for a single sandbox being started or delivered to,
 * falling back to the list read when the one-row route answers 404 or fails.
 */
export function useSandboxSingleRow(
  sandboxId: string | null,
): UseQueryResult<SandboxSingleRowAnswer | null> {
  const binding = useHostBinding();
  const auth = binding === null ? null : binding.auth;
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const enabled = useSandboxReadsEnabled();
  return useQuery(
    sandboxRowQueryOptions(
      auth,
      userId,
      sandboxId,
      enabled && sandboxId !== null && sandboxId !== "",
    ),
  );
}
