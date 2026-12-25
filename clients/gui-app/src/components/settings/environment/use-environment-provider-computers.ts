import {
  useQueries,
  useQueryClient,
  type QueryClient,
  type QueryKey,
  type UseQueryResult,
} from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { anyAbortSignal } from "@traycer-clients/shared/auth/request-abort";
import { subscribeAnyHostRowChanged } from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  hasBorrowableRemoteSession,
  subscribeRemoteSessionReadiness,
} from "@traycer-clients/shared/host-transport/remote/index";
import {
  HostRpcError,
  RetryableTransportError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { hostRefusalOf } from "@traycer-clients/shared/host-transport/host-door-state";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import type { EnvironmentHostSummaries } from "@traycer-clients/shared/environment/configuration-hosts";
import type {
  ProviderId,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import { environmentReadData } from "@/hooks/environment/environment-read-data";
import { hostListKeyIdentity } from "@/hooks/environment/environment-host-list-key";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import { useConnectableHostIds } from "@/hooks/host/use-connectable-host-ids";
import { hostQueryOptions } from "@/hooks/host/use-host-queries";
import type { HostDispatchAdmission } from "@/hooks/host/use-host-query";
import { readHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { useProvidersChangedHosts } from "@/hooks/providers/use-providers-changed-host";
import type { CloudProviderKeyScope } from "@/hooks/providers/use-cloud-provider-api-key-query";
import { isHostTransportFailure } from "@/lib/host-error-toast";
import {
  useAuthService,
  useHostBinding,
  type HostRpcRegistry,
} from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { servesOverLocalSocket } from "@/lib/host/host-messenger";
import {
  cloudReadRefusedWithoutVerdict,
  cloudVerdictPreflight,
} from "@/lib/host/cloud-verdict-preflight";
import { hostNameFromLabel } from "@/lib/host/host-name";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { keepsPersonalLocalRow } from "./hosts-running-configuration-model";
import { removedProfilesForProvider } from "@/components/providers/provider-profile-model";
import type { CachedProviderProfilesReader } from "@/hooks/providers/use-cached-providers-list";

const METHOD = "providers.list";
const REQUIRED_VERSION = {
  method: METHOD,
  version: { major: 10, minor: 20 },
} as const;
export const OFFLINE_REPORT_CACHE_MS = 30 * 60_000;
type ProviderReport =
  | ProvidersListResponse
  | { readonly refusal: HostRpcError };

const inventoryWatches = new WeakMap<QueryClient, Set<string>>();

function watchProviderInventory(
  queryClient: QueryClient,
  inventoryKey: QueryKey,
  inventoryHash: string,
  personal: boolean,
): void {
  const watching = inventoryWatches.get(queryClient) ?? new Set<string>();
  if (watching.has(inventoryHash)) return;
  watching.add(inventoryHash);
  inventoryWatches.set(queryClient, watching);
  const stop = queryClient.getQueryCache().subscribe((event) => {
    if (event.query.queryHash !== inventoryHash) return;
    if (event.type === "updated") retireDeparted();
    if (event.type === "removed") {
      stop();
      watching.delete(inventoryHash);
      retireDeparted();
    }
  });
  function retireDeparted(): void {
    const entry = queryClient.getQueryState<
      EnvironmentHostSummaries,
      HostRpcError
    >(inventoryKey);
    const current =
      entry === undefined ? undefined : environmentReadData(entry);
    if (
      current === undefined &&
      entry !== undefined &&
      environmentReadData({ data: true, error: entry.error }) === true
    )
      return;
    queryClient.removeQueries({
      predicate: (query) => {
        const hostId = query.queryKey[1];
        return (
          query.meta?.providerInventory === inventoryHash &&
          typeof hostId === "string" &&
          !isMember(current, hostId, personal)
        );
      },
    });
  }
  retireDeparted();
}

function canKeepOfflineReport(error: HostRpcError): boolean {
  return (
    environmentReadData({ data: true, error }) === true &&
    (isHostTransportFailure(error) || hostRefusalOf(error)?.retryable === true)
  );
}

function offlineProviderReportError(
  requestId: string,
): RetryableTransportError {
  return new RetryableTransportError({
    code: "RPC_ERROR",
    message: "This computer is offline. Try again when it reconnects.",
    method: METHOD,
    requestId,
    fatalDetails: null,
    replaySafetyFromKey: false,
  });
}

function reportReadError(
  error: HostRpcError,
  hasRpcEndpoint: boolean,
): HostRpcError {
  // The directory can drop the endpoint after preflight while the computer
  // remains enrolled. The requester can report this as a bare RPC error.
  return !hasRpcEndpoint &&
    error.code === "RPC_ERROR" &&
    error.fatalDetails === null &&
    error.doorRefusal === null
    ? offlineProviderReportError(error.requestId)
    : error;
}

function isMember(
  inventory: EnvironmentHostSummaries | undefined,
  hostId: string,
  personal: boolean,
): boolean {
  return (
    inventory?.hosts.some(
      (host) =>
        host.hostId === hostId && (!personal || !keepsPersonalLocalRow(host)),
    ) === true
  );
}

/**
 * The hosts among `hostIds` that answer without a new connection: one this
 * window serves over its local socket, or one with a remote session already
 * open to borrow.
 */
function useReadableWithoutDialing(
  hostIds: readonly string[],
): ReadonlySet<string> {
  const hostClient = useHostBinding()?.hostClient ?? null;
  const idsKey = hostIds.join("\n");
  const subscribe = useCallback((onStoreChange: () => void) => {
    const unsubscribeSessions = subscribeRemoteSessionReadiness(onStoreChange);
    const unsubscribeRows = subscribeAnyHostRowChanged(onStoreChange);
    return () => {
      unsubscribeSessions();
      unsubscribeRows();
    };
  }, []);
  // A string stamp: `useSyncExternalStore` compares with `Object.is`.
  const getStamp = useCallback(
    () =>
      idsKey
        .split("\n")
        .filter((hostId) => {
          if (hostId.length === 0) return false;
          const entry =
            hostClient === null ? null : hostClient.resolveHostById(hostId);
          return (
            (entry !== null && servesOverLocalSocket(entry)) ||
            hasBorrowableRemoteSession(hostId)
          );
        })
        .join("\n"),
    [hostClient, idsKey],
  );
  const stamp = useSyncExternalStore(subscribe, getStamp, getStamp);
  return useMemo(
    () => new Set(stamp.split("\n").filter((id) => id.length > 0)),
    [stamp],
  );
}

export interface EnvironmentProviderComputer {
  readonly hostId: string;
  readonly name: string;
  readonly offline: boolean;
  readonly list: ProvidersListResponse | undefined;
  readonly query: {
    readonly isError: boolean;
    readonly isFetching: boolean;
    readonly refetch: (() => Promise<unknown>) | null;
  };
  readonly authorizeWrite: (
    providerId: ProviderId,
    requireSignIn: boolean,
    checkingLifetime: AbortSignal | undefined,
  ) => Promise<HostDispatchAdmission>;
  readonly profilesReader: (
    providerId: ProviderId,
  ) => CachedProviderProfilesReader;
}

export function useEnvironmentProviderComputers(
  inventory: UseQueryResult<EnvironmentHostSummaries, HostRpcError>,
  scope: CloudProviderKeyScope,
  personal: boolean,
): readonly EnvironmentProviderComputer[] {
  const binding = useHostBinding();
  const auth = useAuthService();
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const queryClient = useQueryClient();
  const inventoryKey = useMemo(
    () =>
      environmentCloudQuery(
        "environment.host.list",
        { environmentId: scope.environmentId },
        scope.viewerId,
        hostListKeyIdentity("left-out"),
      ).queryKey,
    [scope.environmentId, scope.viewerId],
  );
  const inventoryHash = queryClient.defaultQueryOptions({
    queryKey: inventoryKey,
  }).queryHash;
  const getMembership = (): EnvironmentHostSummaries | undefined => {
    const entry = queryClient.getQueryState<
      EnvironmentHostSummaries,
      HostRpcError
    >(inventoryKey);
    return entry === undefined ? undefined : environmentReadData(entry);
  };
  const verifyViewer = (): void => {
    cloudVerdictPreflight(METHOD)();
    const chosen = auth.chosenSignIn();
    if (
      chosen.userId !== scope.viewerId ||
      chosen.identityGeneration !== scope.identityGeneration
    )
      throw cloudReadRefusedWithoutVerdict(METHOD);
  };
  const connectable = useConnectableHostIds();
  const environment =
    authorized && scope.viewerId !== "" && scope.environmentId !== ""
      ? environmentReadData(inventory)
      : undefined;
  const routes = new Set(connectable.hostIds);
  // No host is dialed for this read: only one this window already reaches
  // without a new connection.
  const members = (environment?.hosts ?? []).filter(
    (host) => !personal || !keepsPersonalLocalRow(host),
  );
  const reachable = useReadableWithoutDialing(
    members.map((host) => host.hostId),
  );
  const names = members.map((host) =>
    hostNameFromLabel(host.hostLabel, host.hostId),
  );
  const nameCounts = new Map<string, number>();
  for (const name of names)
    nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
  const computers = members
    .map((host, index) => ({
      hostId: host.hostId,
      name:
        (nameCounts.get(names[index]) ?? 0) > 1
          ? `${names[index]} (${host.hostId.slice(0, 8)})`
          : names[index],
      client: resolveNamedHostClient(binding, host.hostId),
      routable: routes.has(host.hostId) && reachable.has(host.hostId),
    }))
    .sort(
      (a, b) =>
        a.name.localeCompare(b.name) || a.hostId.localeCompare(b.hostId),
    );

  // Membership controls which keys we observe. The request also names the
  // environment so a stale inventory cannot ask a moved computer for accounts.
  const request = {
    method: METHOD,
    params: { native: null, expectedEnvironmentId: scope.environmentId },
  } as const;
  const options = computers.map(({ hostId, client, routable }) => {
    const readiness = readHostReadiness(client);
    const options = hostQueryOptions<
      HostRpcRegistry,
      typeof METHOD,
      ProviderReport
    >(
      {
        client,
        requests: [request],
        cacheKeyIdentity: JSON.stringify([
          scope.viewerId,
          scope.identityGeneration,
        ]),
        options: {
          enabled: routable && readiness.hostId === hostId,
          gcTime: OFFLINE_REPORT_CACHE_MS,
          meta: { providerInventory: inventoryHash },
        },
        preflight: () => {
          verifyViewer();
          if (!isMember(getMembership(), hostId, personal))
            throw new Error(
              "This computer no longer serves the selected environment.",
            );
          if (!readHostReadiness(client).hasRpcEndpoint)
            throw offlineProviderReportError("");
        },
        requiredHostMethodVersion: () => REQUIRED_VERSION,
        mapResponse: ({ response }) => response,
      },
      request,
      // Keep the same cache identity if the directory drops the endpoint.
      { readiness: { ...readiness, hostId }, servedByCloud: false },
      queryClient,
    );
    const read = options.queryFn;
    if (typeof read !== "function") return options;
    return {
      ...options,
      queryFn: async (
        context: Parameters<typeof read>[0],
      ): Promise<ProviderReport> => {
        try {
          return await read(context);
        } catch (error) {
          if (!(error instanceof HostRpcError)) throw error;
          const failure = reportReadError(
            error,
            readHostReadiness(client).hasRpcEndpoint,
          );
          // Store the refusal as the answer. Subsequent transport errors then
          // have no previous account report to bring back.
          if (!canKeepOfflineReport(failure)) return { refusal: failure };
          throw failure;
        }
      },
    };
  });
  const queries = useQueries({ queries: options });
  useEffect(() => {
    if (scope.viewerId !== "" && scope.environmentId !== "")
      watchProviderInventory(
        queryClient,
        inventoryKey,
        inventoryHash,
        personal,
      );
  }, [
    inventoryHash,
    inventoryKey,
    personal,
    queryClient,
    scope.environmentId,
    scope.viewerId,
    inventory.dataUpdatedAt,
  ]);
  useProvidersChangedHosts(
    computers.filter((host) => host.routable).map((host) => host.hostId),
  );

  return computers.map(({ hostId, name, routable, client }, index) => {
    const query = queries[index];
    const queryKey = options[index].queryKey;
    const queryHash = queryClient.defaultQueryOptions({ queryKey }).queryHash;
    const readiness = readHostReadiness(client);
    const interrupted =
      query.error !== null && canKeepOfflineReport(query.error);
    const report = query.data;
    const refused = report !== undefined && "refusal" in report;
    const requireMemberRequester = () => {
      verifyViewer();
      if (!isMember(getMembership(), hostId, personal))
        throw new Error(
          "This computer no longer serves the selected environment.",
        );
      const current = readHostReadiness(client);
      if (client === null || current.hostId === null || !current.hasRpcEndpoint)
        throw offlineProviderReportError("");
      if (current.hostId !== hostId)
        throw new Error(
          "This computer no longer serves the selected environment.",
        );
      return client;
    };
    return {
      hostId,
      name,
      offline: !routable || !readiness.canExecute || interrupted,
      list: refused ? undefined : report,
      query: {
        isError: query.isError || refused,
        isFetching: query.isFetching,
        refetch: query.isEnabled ? query.refetch : null,
      },
      profilesReader: (providerId) => ({
        listedProfiles: () => {
          const current = queryClient.getQueryState<
            ProviderReport,
            HostRpcError
          >(queryKey);
          const data = current?.data;
          const list =
            data === undefined || "refusal" in data ? undefined : data;
          return {
            profiles:
              list?.providers.find((state) => state.providerId === providerId)
                ?.profiles ?? [],
            removedProfiles: removedProfilesForProvider(list, providerId),
            readFailed:
              (current?.error !== null && current?.error !== undefined) ||
              (data !== undefined && "refusal" in data),
            profileRecordsEnvironmentId: list?.profileRecordsEnvironmentId,
          };
        },
        rereadList: async () => {
          await query.refetch();
        },
      }),
      authorizeWrite: async (providerId, requireSignIn, checkingLifetime) => {
        checkingLifetime?.throwIfAborted();
        const requester = requireMemberRequester();
        const admission = new AbortController();
        const stillAdmitted = (): boolean => {
          try {
            verifyViewer();
          } catch {
            return false;
          }
          return (
            requester.getActiveHostId() === hostId &&
            isMember(getMembership(), hostId, personal)
          );
        };
        const stop = queryClient.getQueryCache().subscribe((event) => {
          if (
            event.query.queryHash === inventoryHash &&
            !isMember(getMembership(), hostId, personal)
          )
            admission.abort();
          if (
            event.query.queryHash === queryHash &&
            event.type === "updated" &&
            event.action.type === "success"
          ) {
            const data = queryClient.getQueryData<ProviderReport>(queryKey);
            if (data !== undefined && "refusal" in data) admission.abort();
          }
        });
        const stopViewer = useAuthStore.subscribe(() => {
          try {
            verifyViewer();
          } catch {
            admission.abort();
          }
        });
        const release = (): void => {
          stop();
          stopViewer();
        };
        try {
          const checkingSignal =
            checkingLifetime === undefined
              ? admission.signal
              : anyAbortSignal([admission.signal, checkingLifetime]);
          const list =
            await requester.requestWithSignalRequiringHostMethodVersion(
              METHOD,
              request.params,
              checkingSignal,
              REQUIRED_VERSION,
            );
          checkingLifetime?.throwIfAborted();
          requireMemberRequester();
          if (admission.signal.aborted)
            throw new Error(
              "This computer no longer serves the selected environment.",
            );
          const state = list.providers.find(
            (row) => row.providerId === providerId,
          );
          if (state === undefined)
            throw new Error("This computer no longer reports the provider.");
          if (requireSignIn && state.localSignIn?.needsSignIn !== true)
            throw new Error(
              "This computer no longer needs a local sign-in for this provider.",
            );
          const reportUpdateCount = requireSignIn
            ? (queryClient.getQueryState(queryKey)?.dataUpdateCount ?? 0)
            : null;
          return {
            signal: guardHostDispatch(admission.signal, () => {
              if (!stillAdmitted()) return false;
              if (reportUpdateCount === null) return true;
              // A fresh list can supersede this admission while the start queues.
              const latest =
                queryClient.getQueryState<ProviderReport>(queryKey);
              if (
                latest === undefined ||
                latest.dataUpdateCount <= reportUpdateCount
              )
                return true;
              const report = latest.data;
              return (
                report !== undefined &&
                !("refusal" in report) &&
                report.providers.some(
                  (row) =>
                    row.providerId === providerId &&
                    row.localSignIn?.needsSignIn === true,
                )
              );
            }),
            release,
          };
        } catch (error) {
          release();
          if (!(error instanceof HostRpcError)) throw error;
          const failure = reportReadError(
            error,
            readHostReadiness(client).hasRpcEndpoint,
          );
          if (!admission.signal.aborted && !canKeepOfflineReport(failure)) {
            await queryClient.cancelQueries(
              { queryKey, exact: true },
              { revert: false, silent: true },
            );
            queryClient.setQueryData(queryKey, () => ({ refusal: failure }));
          }
          throw failure;
        }
      },
    };
  });
}
