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
  useHostQueryEntryHash,
  useHostQueryWithResponseMap,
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
 * What a cache entry's replies have settled, kept beside the entry rather
 * than in its data: Query reverts the data of a fetch it cancels, and a
 * cancelled recovery ask must not leave the entry free to be asked again.
 */
interface EntryDisposition {
  /** The last reply was `unavailable`, so the entry is not asked again. */
  unavailable: boolean;
  /**
   * The entry's one recovery ask: `owed` once a `loading` answer is in the
   * cache, having come in under a confirmation still in force, and `spent`
   * once asked.
   */
  recovery: "owed" | "spent" | null;
}

const DISPOSITIONS = new WeakMap<object, EntryDisposition>();

function dispositionOf(entry: object): EntryDisposition {
  const known = DISPOSITIONS.get(entry);
  if (known !== undefined) return known;
  const fresh: EntryDisposition = { unavailable: false, recovery: null };
  DISPOSITIONS.set(entry, fresh);
  return fresh;
}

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
 * while none is.
 */
function confirmationOf(session: ArtifactIndexSession): string | null {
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
function answerStaleTime(query: object): number {
  return DISPOSITIONS.get(query)?.unavailable === true
    ? Infinity
    : EPIC_INDEX_ANSWER_STALE_MS;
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
 * exception: a `loading` answer that arrives while the lane already says that
 * same confirmation is in force is asked once more, as a request of its own
 * once that answer is in the cache, by a reader that wants it then. If that
 * ask fails or is cancelled, the `unavailable` answer stands.
 */
export function useEpicIndexQuestion<Method extends EpicIndexQuestionMethod>(
  args: UseEpicIndexQuestionArgs<Method>,
): HostQueryResult<ResponseOfMethod<HostRpcRegistry, Method>> {
  const { session, client, method, params } = args;
  const readConfirmation = useCallback(
    () => (session === null ? null : confirmationOf(session)),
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
  const enabled = args.enabled && confirmation !== null;
  const result = useHostQueryWithResponseMap<
    HostRpcRegistry,
    Method,
    ResponseOfMethod<HostRpcRegistry, Method>
  >({
    client,
    method,
    params,
    cacheKeyIdentity,
    options: { enabled, staleTime: answerStaleTime },
    preflight: () => {
      const entry = queryClient.getQueryCache().get(entryHash);
      if (entry === undefined || !admits(entry)) throw refused();
      const disposition = DISPOSITIONS.get(entry);
      if (disposition?.unavailable !== true) return;
      if (disposition.recovery !== "owed") throw refused();
      disposition.recovery = "spent";
    },
    dispatchIsCurrent,
    mapResponse: ({ response, queryKey }) => {
      const entry = queryClient.getQueryCache().find({ queryKey, exact: true });
      if (entry === undefined) return response;
      const disposition = dispositionOf(entry);
      disposition.unavailable = isUnavailableAnswer(response);
      if (
        isLoadingAnswer(response) &&
        disposition.recovery === null &&
        readConfirmation() === confirmation
      ) {
        disposition.recovery = "owed";
      }
      return response;
    },
  });
  // The owed recovery ask is a fetch of its own, sent once the `loading`
  // answer it follows is in the cache: if it is cancelled, Query reverts to
  // that answer, never to an older one.
  const { data, fetchStatus, refetch } = result;
  useEffect(() => {
    if (!enabled || fetchStatus !== "idle" || !isUnavailableAnswer(data)) {
      return;
    }
    const entry = queryClient.getQueryCache().get(entryHash);
    if (entry === undefined || !admits(entry)) return;
    if (DISPOSITIONS.get(entry)?.recovery !== "owed") return;
    void refetch({ cancelRefetch: false });
  }, [admits, data, enabled, entryHash, fetchStatus, queryClient, refetch]);
  return result;
}
