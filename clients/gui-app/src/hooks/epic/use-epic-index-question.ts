import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { HostRequestControlFlowError } from "@traycer-clients/shared/host-client/host-request-coordinator";
import type {
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import {
  useHostQuery,
  useHostQueryEntryHash,
  type HostQueryResult,
} from "@/hooks/host/use-host-query";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";

export type EpicIndexQuestionMethod =
  | "epic.index.resolvePaths"
  | "epic.index.searchTitles"
  | "epic.index.summarizeSubtrees"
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
function mayAskAgain(entry: object, data: unknown): boolean {
  if (!isUnavailableAnswer(data)) return true;
  return isLoadingAnswer(data) && !RECOVERY_SENT.has(entry);
}

function refused(): HostRequestControlFlowError {
  return new HostRequestControlFlowError("request-superseded");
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
 * `unavailable` answer stands.
 */
export function useEpicIndexQuestion<Method extends EpicIndexQuestionMethod>(
  args: UseEpicIndexQuestionArgs<Method>,
): HostQueryResult<ResponseOfMethod<HostRpcRegistry, Method>> {
  const { session, client, method, params } = args;
  const readConfirmation = useCallback(
    () => (session === null ? null : epicIndexConfirmationOf(session)),
    [session],
  );
  const confirmation = useSyncExternalStore(
    session === null ? NO_SUBSCRIPTION : session.store.subscribe,
    readConfirmation,
  );
  const cacheKeyIdentity = [confirmation];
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
      confirmation !== null &&
      readConfirmation() === confirmation &&
      entry.isActive(),
    [confirmation, readConfirmation],
  );
  const dispatchIsCurrent = (): boolean => {
    const entry = queryClient.getQueryCache().get(entryHash);
    return entry !== undefined && admits(entry);
  };
  const result = useHostQuery<HostRpcRegistry, Method>({
    client,
    method,
    params,
    cacheKeyIdentity,
    options: {
      enabled: args.enabled && confirmation !== null,
      staleTime: answerStaleTime,
    },
    // Judged on the answer Query holds, not on a reply it may not commit: a
    // fetch Query cancels reverts to what was cached before it.
    preflight: () => {
      const entry = queryClient.getQueryCache().get(entryHash);
      if (entry === undefined || !admits(entry)) throw refused();
      if (!mayAskAgain(entry, entry.state.data)) throw refused();
      if (isUnavailableAnswer(entry.state.data)) RECOVERY_SENT.add(entry);
    },
    dispatchIsCurrent,
  });
  // The recovery ask for a cached `loading` answer, sent while a reader wants
  // the entry and the lane still holds the index confirmed under the
  // confirmation it is filed under. `isEnabled` is the query's own, which
  // also waits for the host to be ready.
  const { data, fetchStatus, isEnabled, refetch } = result;
  useEffect(() => {
    if (!isEnabled || fetchStatus !== "idle" || !isLoadingAnswer(data)) return;
    const entry = queryClient.getQueryCache().get(entryHash);
    if (entry === undefined || !admits(entry)) return;
    if (!mayAskAgain(entry, data)) return;
    void refetch({ cancelRefetch: false });
  }, [admits, data, entryHash, fetchStatus, isEnabled, queryClient, refetch]);
  return result;
}
