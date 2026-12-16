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

export type EpicIndexQuestionMethod =
  | "epic.index.resolvePaths"
  | "epic.index.searchTitles"
  | "epic.index.summarizeSubtrees"
  | "epic.index.firstOpenable";

const EPIC_INDEX_ANSWER_STALE_MS = 5_000;

const NO_SUBSCRIPTION = (): (() => void) => () => undefined;

/**
 * Each cache entry's one recovery ask: `owed` while a `loading` answer came
 * in under a confirmation still in force but no reader wanted the entry, and
 * `spent` once asked. An entry absent here has not needed one.
 */
const RECOVERY = new WeakMap<object, "owed" | "spent">();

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
function answerStaleTime(query: {
  readonly state: { readonly data: unknown };
}): number {
  if (!isUnavailableAnswer(query.state.data)) return EPIC_INDEX_ANSWER_STALE_MS;
  return RECOVERY.get(query) === "owed" ? 0 : Infinity;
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
 * next wants it. If that ask fails, the `unavailable` answer stands.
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
  // reach a `refetch()`, a retry already scheduled or a recovery sweep.
  const admits = (entry: { readonly isActive: () => boolean }): boolean =>
    confirmation !== null &&
    readConfirmation() === confirmation &&
    entry.isActive();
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
      if (!isUnavailableAnswer(entry.state.data)) return;
      if (RECOVERY.get(entry) !== "owed") throw refused();
      RECOVERY.set(entry, "spent");
    },
    mapResponse: async ({ response, queryKey, signal }) => {
      if (client === null || !isLoadingAnswer(response)) return response;
      const entry = queryClient.getQueryCache().find({ queryKey, exact: true });
      if (
        entry === undefined ||
        RECOVERY.has(entry) ||
        readConfirmation() !== confirmation
      ) {
        return response;
      }
      if (!entry.isActive()) {
        RECOVERY.set(entry, "owed");
        return response;
      }
      RECOVERY.set(entry, "spent");
      try {
        return await client.requestWithSignal(method, params, signal);
      } catch (error) {
        if (signal.aborted || error instanceof HostRequestControlFlowError) {
          throw error;
        }
        return response;
      }
    },
  });
}
