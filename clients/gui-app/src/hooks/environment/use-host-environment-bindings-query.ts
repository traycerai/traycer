import { useEnvironmentStatusLifecycle } from "@/hooks/environment/use-environment-status-lifecycle";
import { useCallback, useMemo } from "react";
import {
  queryOptions,
  useQueries,
  useQueryClient,
  type QueryKey,
  type UseQueryResult,
} from "@tanstack/react-query";
import type {
  EnvironmentHostBinding,
  EnvironmentHostReadRequest,
} from "@traycer/protocol/host/environment/contracts";
import type { EnvironmentStatusResponseV12 } from "@traycer/protocol/host/environment-schemas";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  hostRpcServingTierHostId,
  readProcessHostRpcTierPlan,
  type HostServingDecision,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import { HostRequestControlFlowError } from "@traycer-clients/shared/host-client/host-request-coordinator";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { readAppServingDecision } from "@/lib/host/app-serving-decision";
import {
  readHostServingDecision,
  useHostServingDecision,
} from "@/lib/host/serving-decision";
import { hostQueryKeys } from "@/lib/query-keys";
import { withHostQueryErrorBoundary } from "@/lib/query/host-query-error-boundary";
import { hostClientUnavailableError } from "@/hooks/host/use-host-query";
import { useConnectableHostIds } from "@/hooks/host/use-connectable-host-ids";
import { useHostNegotiatedMethodVersions } from "@/hooks/host/use-host-negotiated-method-version";
import { environmentStatusQueryOptions } from "@/hooks/environment/use-registered-host-environment-statuses";
import { localRowCohort } from "@/components/settings/environment/local-row-cohort";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { redialHostForRetry } from "@/lib/host/session-connectivity";

const HOST_READ_METHOD = "environment.host.read";
const POOL_READ_METHOD = "environment.binding.read";
const EMPTY_PARAMS: EnvironmentHostReadRequest = {};
const BINDING_STALE_MS = 30_000;

/**
 * Whether the build can read a named host's binding through the account-wide
 * method. The serving computer or pool answers it according to negotiation.
 * Without a pool the caller asks each named host for its own binding.
 */
export function readsHostBindingsFromPool(): boolean {
  return readProcessHostRpcTierPlan().pool !== null;
}

/**
 * The cache entry every reader of `hostId`'s binding shares in this build,
 * for the current answerer. Also used by imperative membership invalidation.
 */
export function hostEnvironmentBindingQueryKey(
  hostId: string,
  viewerUserId: string,
): QueryKey {
  return bindingKey(
    hostId,
    viewerUserId,
    readsHostBindingsFromPool()
      ? bindingReadAnswerer(readAppServingDecision())
      : null,
  );
}

function bindingReadAnswerer(serving: HostServingDecision): string {
  return (
    hostRpcServingTierHostId(
      POOL_READ_METHOD,
      POOL_HOST_ID,
      readProcessHostRpcTierPlan(),
      null,
      serving,
      null,
    ) ?? POOL_HOST_ID
  );
}

function bindingKey(
  hostId: string,
  viewerUserId: string,
  answerer: string | null,
): QueryKey {
  if (answerer !== null) {
    return hostQueryKeys.environmentBindingForViewer(
      answerer,
      hostId,
      viewerUserId,
    );
  }
  return hostQueryKeys.method<HostRpcRegistry, typeof HOST_READ_METHOD>(
    hostId,
    HOST_READ_METHOD,
    EMPTY_PARAMS,
  );
}

export interface HostEnvironmentBindings {
  /** Each answering host's binding, keyed by the host it was asked of. */
  readonly byHostId: ReadonlyMap<string, EnvironmentHostBinding>;
  /**
   * Hosts that run their own settings, by their own `environment.status`
   * (the picker's Local row). They are in no environment, so they are in
   * neither `byHostId` nor `failedHostIds`: never a binding, never Personal,
   * and never a failure. Their binding is not read.
   */
  readonly ownSettingsHostIds: ReadonlyArray<string>;
  /**
   * Hosts whose read FAILED (refused, timed out, unreachable mid-read). They
   * are not in `byHostId`, and a surface that lists candidates by binding
   * says so rather than silently leaving them out - a host that could not be
   * asked is not a host that runs some other environment.
   */
  readonly failedHostIds: ReadonlyArray<string>;
  /**
   * What the account answers for each host whatever the host's own status
   * says or fails to say: `null` while that first answer is awaited, absent
   * when it is not asked (a build without a pool) or could not be read. It
   * can never say that a host runs its own settings: it names such a host
   * Personal, as it does any host bound to no team. So it places a host only
   * together with that configuration's own host list, and only Settings'
   * named entry (`useHostEntryResolution`) reads it.
   */
  readonly accountByHostId: ReadonlyMap<string, EnvironmentHostBinding | null>;
  /**
   * Asks the failed hosts again: the status of a host whose status failed
   * (its binding follows from the answer), the binding of one whose binding
   * failed. A person's Retry: the computer each failed read went to (the
   * host for its status, the pool for a binding the pool serves) redials
   * first, since a failed read can be a failed dial. A no-op when none failed.
   */
  readonly retryFailed: () => void;
}

/**
 * SEVERAL hosts' bindings at once - the create form's question "which of my
 * hosts run this environment?" (Tracy Bots) and Settings' host labels. One
 * query per host under {@link hostEnvironmentBindingQueryKey}, so the answer
 * coalesces with the Settings picker's read of the same host and takes its
 * bind. In a build with a pool each row is read by the account answerer, which needs
 * no connection to the host; without one each host is asked for its own,
 * resolved by name through the binding seam, never by borrowing the
 * subtree's ambient host identity.
 *
 * A host's own `environment.status` comes first: one that runs its own
 * settings is in no environment, which the pool would answer as Personal and
 * the host itself refuses to answer at all. So its status is read, and its
 * binding is not used, before either. Without a pool the binding is asked
 * only once the status has said otherwise, of the same host, so the host is
 * never asked for a binding it refuses. With a pool the status is read for
 * the hosts this client can dial, and the pool's answer for one of them
 * waits for it; a host this client cannot dial, or whose status predates the
 * method, keeps the binding alone, as before. A status read that fails is a
 * failed host, never the pool's Personal.
 */
export function useHostEnvironmentBindings(
  hostIds: ReadonlyArray<string>,
  enabled: boolean,
): HostEnvironmentBindings {
  const binding = useHostBinding();
  const viewerUserId = useCloudChatViewerId();
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const fromPool = readsHostBindingsFromPool();
  const resolveHost = useCallback(
    (hostId: string) => binding?.hostClient.resolveHostById(hostId) ?? null,
    [binding],
  );
  const serving = useHostServingDecision(resolveHost, POOL_READ_METHOD);
  const accountAnswerer = fromPool ? bindingReadAnswerer(serving) : null;
  const connectable = useConnectableHostIds();
  const idsKey = hostIds.join("\n");
  const hostIdList = useMemo(
    () => idsKey.split("\n").filter((id) => id.length > 0),
    [idsKey],
  );
  // Whose status is read: every host without a pool (the binding is asked
  // of the host anyway), and with one the hosts this client can dial, once
  // the directory has said which those are.
  const readsStatus = useCallback(
    (hostId: string): boolean =>
      !fromPool ||
      (connectable.resolved && connectable.hostIds.includes(hostId)),
    [connectable.hostIds, connectable.resolved, fromPool],
  );
  // A host the directory has not placed yet is waited for, not read alone.
  // With no runtime to ask, nothing is waited for: the binding read reports
  // that it has no client, as it always did.
  const awaitsStatus = useCallback(
    (hostId: string): boolean =>
      binding !== null && (!connectable.resolved || readsStatus(hostId)),
    [binding, connectable.resolved, readsStatus],
  );
  // A status read that errors on a host whose completed handshake lacks the
  // method is a host too old to answer, not a failure: its binding answers
  // alone. A host with no completed handshake is not known to be old, so
  // its failed status stays failed.
  const statusVersions = useHostNegotiatedMethodVersions(
    hostIdList,
    "environment.status",
  );
  // Joined into one string so a re-render that changed no answer keeps the
  // bindings' `combine` below, and what it returns, the same.
  const combineStatuses = useCallback(
    (results: Array<UseQueryResult<EnvironmentStatusResponseV12>>): string =>
      results
        .map((result, index) => {
          const hostId = hostIdList[index] ?? "";
          const answer = hostStatusAnswer(result, awaitsStatus(hostId));
          return answer === "failed" && statusVersions.get(hostId) === false
            ? "other"
            : answer;
        })
        .join("\n"),
    [awaitsStatus, hostIdList, statusVersions],
  );
  useEnvironmentStatusLifecycle(enabled ? hostIdList : []);
  const statusKey = useQueries({
    queries: hostIdList.map((hostId) =>
      environmentStatusQueryOptions(
        binding,
        hostId,
        enabled && binding !== null && readsStatus(hostId),
      ),
    ),
    combine: combineStatuses,
  });
  const statusAnswers = useMemo(
    () => statusKey.split("\n").map(parseHostStatusAnswer),
    [statusKey],
  );
  const queryClient = useQueryClient();
  // Once the status answers, the binding follows from it: no-pool reads turn
  // on for a host somewhere else, and the pool's answer is already held.
  const refetchStatus = useCallback(
    (hostId: string): Promise<void> =>
      queryClient.refetchQueries({
        queryKey: environmentStatusQueryOptions(binding, hostId, true).queryKey,
        exact: true,
      }),
    [binding, queryClient],
  );
  const combine = useCallback(
    (
      results: Array<UseQueryResult<EnvironmentHostBinding>>,
    ): HostEnvironmentBindings => {
      const byHostId = new Map<string, EnvironmentHostBinding>();
      const accountByHostId = new Map<string, EnvironmentHostBinding | null>();
      const ownSettingsHostIds: string[] = [];
      const failedHostIds: string[] = [];
      // The computer each failed read went to, which its Retry asks again: a
      // binding read served by the pool went to the pool, not the subject.
      const redialHostIds = new Set<string>();
      const failedRetries: Array<() => Promise<unknown>> = [];
      // Positional, and safe by construction: `useQueries` returns results in
      // the order the queries were given, so index `n` is `hostIdList[n]`.
      results.forEach((result, index) => {
        if (index >= hostIdList.length) return;
        const hostId = hostIdList[index];
        const status = statusAnswers[index];
        if (
          fromPool &&
          result.status !== "error" &&
          result.data !== undefined
        ) {
          accountByHostId.set(hostId, result.data);
        } else if (fromPool && result.isLoading) {
          accountByHostId.set(hostId, null);
        }
        if (status === "own_settings") {
          ownSettingsHostIds.push(hostId);
        } else if (status === "unsettled") {
          // Not yet known: neither a binding nor a failure.
        } else if (status === "failed") {
          failedHostIds.push(hostId);
          redialHostIds.add(hostId);
          failedRetries.push(() => refetchStatus(hostId));
        } else if (result.status === "error") {
          // The status that let the binding be asked is re-read FIRST, so a
          // binding cannot answer for a host the fresh status names Local.
          failedHostIds.push(hostId);
          redialHostIds.add(fromPool ? POOL_HOST_ID : hostId);
          failedRetries.push(() =>
            refetchStatus(hostId).then(() => result.refetch()),
          );
        } else if (result.data !== undefined) {
          byHostId.set(hostId, result.data);
        }
      });
      return {
        byHostId,
        ownSettingsHostIds,
        failedHostIds,
        accountByHostId,
        retryFailed: () => {
          for (const hostId of redialHostIds) redialHostForRetry(hostId);
          for (const retry of failedRetries) void retry();
        },
      };
    },
    [fromPool, hostIdList, refetchStatus, statusAnswers],
  );
  return useQueries({
    queries: hostIdList.map((hostId, index) =>
      // The key names the account answerer for this viewer or the named
      // host's own read. Runtime binding identity can move without changing
      // either cache scope.
      // eslint-disable-next-line @tanstack/query/exhaustive-deps
      queryOptions({
        queryKey: bindingKey(hostId, viewerUserId, accountAnswerer),
        queryFn: ({ queryKey, signal }): Promise<EnvironmentHostBinding> => {
          if (accountAnswerer !== null) {
            return withHostQueryErrorBoundary(POOL_READ_METHOD, async () => {
              cloudVerdictPreflight(POOL_READ_METHOD)();
              if (binding === null) {
                throw hostClientUnavailableError(POOL_READ_METHOD);
              }
              if (
                bindingReadAnswerer(readHostServingDecision(resolveHost)) !==
                accountAnswerer
              ) {
                void queryClient.cancelQueries(
                  { queryKey, exact: true },
                  { revert: true, silent: true },
                );
                throw new HostRequestControlFlowError("authority-superseded");
              }
              const client =
                binding.hostClient.createRequesterForHostId(accountAnswerer);
              return client.requestWithSignal(
                POOL_READ_METHOD,
                { hostId },
                signal,
              );
            });
          }
          return withHostQueryErrorBoundary(HOST_READ_METHOD, async () => {
            const client = resolveNamedHostClient(binding, hostId);
            if (client === null) {
              throw hostClientUnavailableError(HOST_READ_METHOD);
            }
            return client.requestWithSignal(
              HOST_READ_METHOD,
              EMPTY_PARAMS,
              signal,
            );
          });
        },
        // The pool's answer is the account's: wait for the viewer it is
        // filed under, and for a session the cloud has verified. The host's
        // own is asked only once its status has said it is in an
        // environment.
        enabled:
          enabled &&
          (fromPool
            ? cloudAuthorized && viewerUserId.length > 0
            : statusAnswers[index] === "other"),
        staleTime: BINDING_STALE_MS,
        refetchOnWindowFocus: false,
      }),
    ),
    combine,
  });
}

/**
 * What a host's own `environment.status` says for its binding: it runs its
 * own settings, it is somewhere else (`other`), it has not said yet, or its
 * read `failed`. A failed status is a failed read, never "no answer": the
 * pool would name an unbound host Personal, and that host may run its own
 * settings. A host that is not waited for (`awaited` false), such as one
 * whose status predates the method, is `other` at once, and the binding
 * alone answers for it.
 */
export type HostStatusAnswer =
  | "own_settings"
  | "other"
  | "unsettled"
  | "failed";

export function hostStatusAnswer(
  result: UseQueryResult<EnvironmentStatusResponseV12>,
  awaited: boolean,
): HostStatusAnswer {
  if (!awaited) return "other";
  if (result.status === "error") return "failed";
  if (result.data === undefined) return "unsettled";
  return localRowCohort(result.data).kind === "local"
    ? "own_settings"
    : "other";
}

function parseHostStatusAnswer(value: string): HostStatusAnswer {
  if (value === "own_settings" || value === "unsettled" || value === "failed") {
    return value;
  }
  return "other";
}
