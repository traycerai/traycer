import { useCallback, useSyncExternalStore } from "react";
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
import type { ArtifactIndexState } from "@/stores/epics/artifact-index/artifact-index-store";

export type EpicIndexQuestionMethod =
  | "epic.index.resolvePaths"
  | "epic.index.searchTitles"
  | "epic.index.summarizeSubtrees"
  | "epic.index.firstOpenable";

const EPIC_INDEX_ANSWER_STALE_MS = 5_000;

const NO_SUBSCRIPTION = (): (() => void) => () => undefined;

/** The cache entries whose one recovery ask has been spent. */
const RECOVERY_ASKED = new WeakSet<object>();

/**
 * The confirmation an answer belongs to: the authority epoch and which of the
 * lane's confirmations of the index is in force, or `null` while none is.
 */
function confirmationOf(state: ArtifactIndexState): string | null {
  return state.indexConfirmed
    ? JSON.stringify([state.authorityEpoch, state.indexConfirmations])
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

/** An `unavailable` answer stays until the next confirmation moves the key. */
function answerStaleTime(query: {
  readonly state: { readonly data: unknown };
}): number {
  return isUnavailableAnswer(query.state.data)
    ? Infinity
    : EPIC_INDEX_ANSWER_STALE_MS;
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
 * is asked afresh each time the index is confirmed and an answer from an
 * earlier confirmation is never shown. An `unavailable` answer is not asked
 * again under the confirmation it came in, by a timer, a retry or a recovery
 * sweep, with one exception: the first one to arrive while the lane still says
 * that same confirmation is in force is asked once more, since the index was
 * not loading when the lane last spoke.
 */
export function useEpicIndexQuestion<Method extends EpicIndexQuestionMethod>(
  args: UseEpicIndexQuestionArgs<Method>,
): HostQueryResult<ResponseOfMethod<HostRpcRegistry, Method>> {
  const { session, client, method, params } = args;
  const readConfirmation = useCallback(
    () => (session === null ? null : confirmationOf(session.store.getState())),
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
  const enabled = args.enabled && confirmation !== null;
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
      enabled,
      staleTime: answerStaleTime,
    },
    // `enabled` does not reach a `refetch()`, a retry already scheduled or a
    // recovery sweep's invalidation, so each dispatch reads the lane again.
    preflight: () => {
      if (
        !enabled ||
        readConfirmation() !== confirmation ||
        isUnavailableAnswer(
          queryClient.getQueryCache().get(entryHash)?.state.data,
        )
      ) {
        throw new HostRequestControlFlowError("request-superseded");
      }
    },
    mapResponse: async ({ response, queryKey, signal }) => {
      if (
        client === null ||
        !isUnavailableAnswer(response) ||
        readConfirmation() !== confirmation
      ) {
        return response;
      }
      const query = queryClient.getQueryCache().find({ queryKey, exact: true });
      if (query === undefined || RECOVERY_ASKED.has(query)) return response;
      RECOVERY_ASKED.add(query);
      return client.requestWithSignal(method, params, signal);
    },
  });
}
