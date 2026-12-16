import { useCallback, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { HostRequestControlFlowError } from "@traycer-clients/shared/host-client/host-request-coordinator";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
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
   * The entry's one recovery ask: `owed` while a `loading` answer came in
   * under a confirmation still in force but no reader wanted the entry, and
   * `spent` once asked.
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

/**
 * An `unavailable` answer stays until the next confirmation moves the key,
 * unless its recovery ask is owed, which the next reader to want it sends.
 */
function answerStaleTime(query: object): number {
  const disposition = DISPOSITIONS.get(query);
  if (disposition?.unavailable !== true) return EPIC_INDEX_ANSWER_STALE_MS;
  return disposition.recovery === "owed" ? 0 : Infinity;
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
 * same confirmation is in force is asked once more, at once or when a reader
 * next wants it. If that ask fails or is cancelled, the `unavailable` answer
 * stands.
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
  const admits = (entry: { readonly isActive: () => boolean }): boolean =>
    confirmation !== null &&
    readConfirmation() === confirmation &&
    entry.isActive();
  const dispatchIsCurrent = (): boolean => {
    const entry = queryClient.getQueryCache().get(entryHash);
    return entry !== undefined && admits(entry);
  };
  return useHostQueryWithResponseMap<
    HostRpcRegistry,
    Method,
    ResponseOfMethod<HostRpcRegistry, Method>
  >({
    client,
    method,
    params,
    cacheKeyIdentity,
    options: {
      enabled: args.enabled && confirmation !== null,
      staleTime: answerStaleTime,
    },
    preflight: () => {
      const entry = queryClient.getQueryCache().get(entryHash);
      if (entry === undefined || !admits(entry)) throw refused();
      const disposition = DISPOSITIONS.get(entry);
      if (disposition?.unavailable !== true) return;
      if (disposition.recovery !== "owed") throw refused();
      disposition.recovery = "spent";
    },
    dispatchIsCurrent,
    mapResponse: async ({ response, queryKey, signal }) => {
      const entry = queryClient.getQueryCache().find({ queryKey, exact: true });
      if (entry === undefined) return response;
      const disposition = dispositionOf(entry);
      disposition.unavailable = isUnavailableAnswer(response);
      if (
        client === null ||
        !isLoadingAnswer(response) ||
        disposition.recovery !== null ||
        readConfirmation() !== confirmation
      ) {
        return response;
      }
      if (!entry.isActive()) {
        disposition.recovery = "owed";
        return response;
      }
      disposition.recovery = "spent";
      try {
        const recovered = await client.requestWithOptions(method, params, {
          idempotencyKey: null,
          responseTimeoutMs: null,
          requiredHostMethodVersion: null,
          signal,
          dispatchSignal: guardHostDispatch(
            AbortSignal.any([signal]),
            dispatchIsCurrent,
          ),
        });
        disposition.unavailable = isUnavailableAnswer(recovered);
        return recovered;
      } catch (error) {
        if (signal.aborted || error instanceof HostRequestControlFlowError) {
          throw error;
        }
        return response;
      }
    },
  });
}
