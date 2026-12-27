import { useCallback, useEffect, useSyncExternalStore } from "react";
import {
  notifyManager,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { HostRequestControlFlowError } from "@traycer-clients/shared/host-client/host-request-coordinator";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import {
  useHostQuery,
  useHostQueryEntryHash,
  type SingleHostQueryResult,
} from "@/hooks/host/use-host-query";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";

export type EpicIndexQuestionMethod =
  | "epic.index.resolvePaths"
  | "epic.index.searchTitles"
  | "epic.index.summarizeSubtrees"
  | "epic.index.canExportSelection"
  | "epic.index.firstOpenable";

const EPIC_INDEX_ANSWER_STALE_MS = 5_000;

const NO_SUBSCRIPTION = (): (() => void) => () => undefined;

/**
 * The cache entries whose one recovery ask has been sent. Kept beside the
 * entry rather than in its data: the recovery is a fetch of its own, sent
 * once the `loading` answer it follows is in the cache, so a recovery Query
 * cancels reverts to that answer, and this keeps it from being asked again.
 */
const RECOVERY_SENT = new WeakSet<object>();
const PATH_DISPATCHES_ADMITTED = new WeakSet<AbortSignal>();

/**
 * A number for each index session, so a task opened again on the same
 * computer, whose new store counts its confirmations from zero under the
 * same authority epoch, never reads the answers of the session before it.
 */
const SESSION_INSTANCES = new WeakMap<ArtifactIndexSession, number>();
let sessionInstanceCount = 0;

function sessionInstanceOf(session: ArtifactIndexSession): number {
  const known = SESSION_INSTANCES.get(session);
  if (known !== undefined) return known;
  sessionInstanceCount += 1;
  SESSION_INSTANCES.set(session, sessionInstanceCount);
  return sessionInstanceCount;
}

/**
 * The confirmation an answer belongs to: the session, the authority epoch
 * and which of the lane's confirmations of the index is in force, or `null`
 * while none is. A reader that keeps an answer past its question keeps it
 * only while this is unchanged.
 */
export function epicIndexConfirmationOf(
  session: ArtifactIndexSession,
): string | null {
  const state = session.store.getState();
  return state.indexConfirmed
    ? JSON.stringify([
        sessionInstanceOf(session),
        state.authorityEpoch,
        state.indexConfirmations,
      ])
    : null;
}

export function useEpicIndexConfirmation(
  session: ArtifactIndexSession | null,
): string | null {
  const readConfirmation = useCallback(
    () => (session === null ? null : epicIndexConfirmationOf(session)),
    [session],
  );
  return useSyncExternalStore(
    session === null ? NO_SUBSCRIPTION : session.store.subscribe,
    readConfirmation,
  );
}

/**
 * Retire a path flight synchronously when its confirmation ends. The host
 * coordinator can otherwise join a new confirmation to the old queued ask.
 */
export function subscribeToEpicIndexConfirmationLoss(
  session: ArtifactIndexSession,
  confirmation: string,
  onLoss: () => void,
): () => void {
  return session.store.subscribe((current, previous) => {
    if (
      current.indexConfirmed === previous.indexConfirmed &&
      current.authorityEpoch === previous.authorityEpoch &&
      current.indexConfirmations === previous.indexConfirmations
    ) {
      return;
    }
    if (epicIndexConfirmationOf(session) !== confirmation) onLoss();
  });
}

function isUnavailableAnswer(data: unknown): boolean {
  return (
    typeof data === "object" &&
    data !== null &&
    "kind" in data &&
    data.kind === "unavailable"
  );
}

/**
 * `unavailable` because the index was loading. The contract allows that the
 * lane already says it is confirmed when this arrives; a `notOpen` answer
 * waits for the lane to open and confirm.
 */
function isLoadingAnswer(data: unknown): boolean {
  return (
    typeof data === "object" &&
    data !== null &&
    "kind" in data &&
    data.kind === "unavailable" &&
    "reason" in data &&
    data.reason === "loading"
  );
}

/** An `unavailable` answer stays until the next confirmation moves the key. */
function answerStaleTime(query: {
  readonly state: { readonly data: unknown };
}): number {
  return isUnavailableAnswer(query.state.data)
    ? Infinity
    : EPIC_INDEX_ANSWER_STALE_MS;
}

/**
 * Whether a request may be sent for an entry whose cached answer is this:
 * any request while it is not `unavailable`, and for a `loading` answer its
 * one recovery ask.
 */
interface EpicIndexQuestionEntry {
  readonly state: { readonly data: unknown };
}

export function epicIndexQuestionMayAsk(
  entry: EpicIndexQuestionEntry,
): boolean {
  const { data } = entry.state;
  if (!isUnavailableAnswer(data)) return true;
  return isLoadingAnswer(data) && !RECOVERY_SENT.has(entry);
}

/** Mounted and on-demand reads spend the same recovery for this cache entry. */
export function claimEpicIndexQuestionAsk(
  entry: EpicIndexQuestionEntry,
  interactive: boolean,
): boolean {
  const unavailable = isUnavailableAnswer(entry.state.data);
  if (!epicIndexQuestionMayAsk(entry) || (interactive && unavailable)) {
    return false;
  }
  if (unavailable) RECOVERY_SENT.add(entry);
  return true;
}

/** The coordinator and transport can check the same attempt more than once. */
export function claimEpicIndexResolvePathsDispatch(
  entry: EpicIndexQuestionEntry,
  dispatch: AbortSignal,
): boolean {
  if (PATH_DISPATCHES_ADMITTED.has(dispatch)) return true;
  if (!claimEpicIndexQuestionAsk(entry, false)) return false;
  PATH_DISPATCHES_ADMITTED.add(dispatch);
  return true;
}

function refused(): HostRequestControlFlowError {
  return new HostRequestControlFlowError("request-superseded");
}

/** Whether the client's own retry policy retries a failed ask, as Query reads it. */
function clientRetries(
  queryClient: QueryClient,
  failureCount: number,
  error: Error,
): boolean {
  const policy = queryClient.getDefaultOptions().queries?.retry;
  if (typeof policy === "function") return policy(failureCount, error);
  if (typeof policy === "number") return failureCount < policy;
  // Query's own default where the client sets none: three retries.
  return policy ?? failureCount < 3;
}

/**
 * What a reader that keeps its previous answer shows while the next question
 * is answered: the previous entry's answer, only when it was filed under the
 * same confirmation, the last segment of every key here.
 */
function previousAnswerUnder(
  confirmation: string | null,
): <T>(
  previousData: T | undefined,
  previousQuery: { readonly queryKey: readonly unknown[] } | undefined,
) => T | undefined {
  return (previousData, previousQuery) =>
    confirmation !== null &&
    previousQuery?.queryKey.at(-1) === confirmation &&
    !isUnavailableAnswer(previousData)
      ? previousData
      : undefined;
}

export interface UseEpicIndexQuestionArgs<
  Method extends EpicIndexQuestionMethod,
> {
  /** The task's index session; `null` asks nothing. */
  readonly session: ArtifactIndexSession | null;
  /** The task session's own host client: the computer that serves its index lane. */
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly method: Method;
  readonly params: RequestOfMethod<HostRpcRegistry, Method>;
  readonly enabled: boolean;
  /**
   * Shows the previous answer while the next question is answered, under the
   * same confirmation only: for a reader that asks again as the person types.
   */
  readonly keepPreviousAnswer: boolean;
  /** An open selection dialog owns its cursor cache and can discard it. */
  readonly passId?: string;
  /** The backend and confirmation that own a selection pass's cursor. */
  readonly passIsCurrent?: () => boolean;
}

/**
 * One `epic.index.*` question, asked of the computer that serves the task's
 * index lane while the lane says that computer's index is confirmed.
 *
 * Each answer is filed under the confirmation it was asked in, so a question
 * is asked afresh each time the index is confirmed, and in each session, and
 * an answer from an earlier confirmation is never shown. Every request is
 * sent only while a reader wants the answer and that confirmation is still in
 * force. An `unavailable` answer is not asked again under the confirmation it
 * came in, by a timer, a retry, a refetch or a recovery sweep, with one
 * exception: a `loading` answer, once it is in the cache, is asked once more
 * while the lane still says the confirmation it came in under is in force,
 * and a reader wants it. If that ask fails or is cancelled, the
 * `unavailable` answer stands; a failure is not retried, and stands with it.
 * Export eligibility is refreshed by the toolbar on interaction or new
 * evidence.
 */
export function useEpicIndexQuestion<Method extends EpicIndexQuestionMethod>(
  args: UseEpicIndexQuestionArgs<Method>,
): SingleHostQueryResult<ResponseOfMethod<HostRpcRegistry, Method>> {
  const { session, client, method, params, passIsCurrent } = args;
  const interactive = method === "epic.index.canExportSelection";
  const confirmation = useEpicIndexConfirmation(session);
  const cacheKeyIdentity =
    args.passId === undefined ? [confirmation] : [args.passId, confirmation];
  const entryHash = useHostQueryEntryHash<HostRpcRegistry, Method>({
    client,
    method,
    params,
    cacheKeyIdentity,
  });
  const queryClient = useQueryClient();
  // Read when a request is about to leave, not at render: `enabled` does not
  // reach a `refetch()`, a retry already scheduled, a recovery sweep or a
  // request waiting in the host client's queue.
  const admits = useCallback(
    (entry: { readonly isActive: () => boolean }): boolean =>
      session !== null &&
      confirmation !== null &&
      epicIndexConfirmationOf(session) === confirmation &&
      (passIsCurrent?.() ?? true) &&
      entry.isActive(),
    [passIsCurrent, confirmation, session],
  );
  const dispatchIsCurrent = (dispatch: AbortSignal): boolean => {
    const entry = queryClient.getQueryCache().get(entryHash);
    if (entry === undefined || !admits(entry)) return false;
    return (
      method !== "epic.index.resolvePaths" ||
      claimEpicIndexResolvePathsDispatch(entry, dispatch)
    );
  };
  // Inferred here rather than in place: `Method` leaves the host query's
  // option type conditional, and a `retry` written into it is refused.
  const options = {
    enabled: args.enabled && confirmation !== null,
    staleTime: interactive ? Infinity : answerStaleTime,
    ...(interactive
      ? { refetchOnWindowFocus: false, refetchOnReconnect: false }
      : {}),
    placeholderData: args.keepPreviousAnswer
      ? previousAnswerUnder(confirmation)
      : undefined,
    // The recovery ask of a cached `loading` answer is never retried: its
    // first failure stands. Waiting out a retry's delay, a host sweep may
    // cancel it back to the `unavailable` answer, dropping the failure with
    // nothing left to ask. An invalid selection cursor also ends its pass.
    // Other failures keep the client's own retry policy.
    retry: (failureCount: number, error: Error): boolean => {
      if (interactive) return false;
      const entry = queryClient.getQueryCache().get(entryHash);
      if (entry !== undefined && isUnavailableAnswer(entry.state.data)) {
        return false;
      }
      if (
        args.passIsCurrent !== undefined &&
        error instanceof HostRpcError &&
        error.code === "E_INVALID_ARGUMENT"
      ) {
        return false;
      }
      return clientRetries(queryClient, failureCount, error);
    },
  };
  const result = useHostQuery<HostRpcRegistry, Method>({
    client,
    method,
    params,
    cacheKeyIdentity,
    options,
    // Judged on the answer Query holds, not on a reply it may not commit: a
    // fetch Query cancels reverts to what was cached before it.
    preflight: () => {
      const entry = queryClient.getQueryCache().get(entryHash);
      if (entry === undefined || !admits(entry)) throw refused();
      const admitted =
        method === "epic.index.resolvePaths"
          ? epicIndexQuestionMayAsk(entry)
          : claimEpicIndexQuestionAsk(entry, interactive);
      if (!admitted) throw refused();
    },
    dispatchIsCurrent,
  });
  useEffect(() => {
    if (
      method !== "epic.index.resolvePaths" ||
      session === null ||
      confirmation === null
    )
      return;
    return subscribeToEpicIndexConfirmationLoss(session, confirmation, () => {
      void queryClient.getQueryCache().get(entryHash)?.cancel({ revert: true });
    });
  }, [confirmation, entryHash, method, queryClient, session]);
  // The recovery ask for a cached `loading` answer, sent while a reader wants
  // the entry and the lane still holds the index confirmed under the
  // confirmation it is filed under. `isEnabled` is the query's own, which
  // also waits for the host to be ready.
  const { data, fetchStatus, isEnabled, refetch } = result;
  useEffect(() => {
    if (interactive) return;
    if (!isEnabled || fetchStatus !== "idle" || !isLoadingAnswer(data)) return;
    const entry = queryClient.getQueryCache().get(entryHash);
    if (entry === undefined || !admits(entry)) return;
    if (!isLoadingAnswer(entry.state.data) || !epicIndexQuestionMayAsk(entry))
      return;
    void refetch({ cancelRefetch: false });
  }, [
    admits,
    data,
    entryHash,
    fetchStatus,
    interactive,
    isEnabled,
    queryClient,
    refetch,
  ]);
  return result;
}

// Query can reuse the same loading answer after the recovery ask. Subscribe
// to the entry so even an identical reply can end the wait.
function useUnavailableAnswerState(entryHash: string | null) {
  const client = useQueryClient();
  const subscribe = useCallback(
    (onChange: () => void) => {
      const notify = notifyManager.batchCalls(onChange);
      return client.getQueryCache().subscribe(({ query }) => {
        if (query.queryHash === entryHash) notify();
      });
    },
    [client, entryHash],
  );
  const read = useCallback((): "recovering" | "failed" | null => {
    if (entryHash === null) return null;
    const entry = client.getQueryCache().get(entryHash);
    if (entry === undefined || !isUnavailableAnswer(entry.state.data))
      return null;
    return entry.state.fetchStatus !== "idle" || epicIndexQuestionMayAsk(entry)
      ? "recovering"
      : "failed";
  }, [client, entryHash]);
  return useSyncExternalStore(
    entryHash === null ? NO_SUBSCRIPTION : subscribe,
    read,
    read,
  );
}

export function useEpicIndexQuestionWithRecovery<
  Method extends EpicIndexQuestionMethod,
>(
  args: UseEpicIndexQuestionArgs<Method>,
): {
  result: SingleHostQueryResult<ResponseOfMethod<HostRpcRegistry, Method>>;
  recovering: boolean;
} {
  const result = useEpicIndexQuestion(args);
  const state = useUnavailableAnswerState(
    args.method !== "epic.index.canExportSelection" &&
      result.isEnabled &&
      result.fetchStatus === "idle" &&
      isLoadingAnswer(result.data)
      ? result.entryHash
      : null,
  );
  return { result, recovering: state === "recovering" };
}

/**
 * Whether a question ended with nothing to read: its request failed, or its
 * answer is `unavailable` and is not asked again under this confirmation. A
 * `loading` answer still has its recovery ask to come.
 */
export function useEpicIndexQuestionFailed(
  question: Pick<
    SingleHostQueryResult<unknown>,
    "data" | "entryHash" | "fetchStatus" | "isEnabled" | "isError"
  >,
): boolean {
  const idle = question.isEnabled && question.fetchStatus === "idle";
  const state = useUnavailableAnswerState(
    idle && isUnavailableAnswer(question.data) ? question.entryHash : null,
  );
  return idle && (question.isError || state === "failed");
}
