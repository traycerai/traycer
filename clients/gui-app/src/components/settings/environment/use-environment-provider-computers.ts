import {
  useQueries,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { hostRefusalOf } from "@traycer-clients/shared/host-transport/host-door-state";
import type { EnvironmentHostListResponseV12 } from "@traycer/protocol/host/environment/contracts";
import type {
  ProviderId,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import { environmentReadData } from "@/hooks/environment/environment-read-data";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import { useConnectableHostIds } from "@/hooks/host/use-connectable-host-ids";
import { hostQueryOptions } from "@/hooks/host/use-host-queries";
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

const METHOD = "providers.list";
const REQUIRED_VERSION = {
  method: METHOD,
  version: { major: 10, minor: 20 },
} as const;
const OFFLINE_REPORT_CACHE_MS = 30 * 60_000;
type ProviderReport =
  | ProvidersListResponse
  | { readonly refusal: HostRpcError };

function canKeepOfflineReport(error: HostRpcError): boolean {
  return (
    environmentReadData({ data: true, error }) === true &&
    (isHostTransportFailure(error) || hostRefusalOf(error)?.retryable === true)
  );
}

function isMember(
  inventory: EnvironmentHostListResponseV12 | undefined,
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

export interface EnvironmentProviderComputer {
  readonly hostId: string;
  readonly name: string;
  readonly offline: boolean;
  readonly list: ProvidersListResponse | undefined;
  readonly query: {
    readonly isError: boolean;
    readonly refetch: () => Promise<unknown>;
  };
  readonly authorizeWrite: (
    providerId: ProviderId,
    requireSignIn: boolean,
  ) => Promise<void>;
}

export function useEnvironmentProviderComputers(
  inventory: UseQueryResult<EnvironmentHostListResponseV12, HostRpcError>,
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
        [],
      ).queryKey,
    [scope.environmentId, scope.viewerId],
  );
  const inventoryHash = queryClient.defaultQueryOptions({
    queryKey: inventoryKey,
  }).queryHash;
  const getMembership = (): EnvironmentHostListResponseV12 | undefined => {
    const entry = queryClient.getQueryState<
      EnvironmentHostListResponseV12,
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
  const members = (environment?.hosts ?? []).filter(
    (host) => !personal || !keepsPersonalLocalRow(host),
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
      routable: routes.has(host.hostId),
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
          // Store the refusal as the answer. Subsequent transport errors then
          // have no previous account report to bring back.
          if (error instanceof HostRpcError && !canKeepOfflineReport(error))
            return { refusal: error };
          throw error;
        }
      },
    };
  });
  const queries = useQueries({ queries: options });
  useEffect(() => {
    const retireDepartedReports = (): void => {
      const entry = queryClient.getQueryState<
        EnvironmentHostListResponseV12,
        HostRpcError
      >(inventoryKey);
      if (
        entry === undefined ||
        (entry.data === undefined && entry.error === null)
      )
        return;
      const current = environmentReadData(entry);
      if (
        current === undefined &&
        entry.error !== null &&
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
    };
    retireDepartedReports();
    return queryClient.getQueryCache().subscribe((event) => {
      if (event.query.queryHash === inventoryHash && event.type === "updated")
        retireDepartedReports();
    });
  }, [inventoryHash, inventoryKey, personal, queryClient]);
  useProvidersChangedHosts(
    computers.filter((host) => host.routable).map((host) => host.hostId),
  );

  return computers.map(({ hostId, name, routable, client }, index) => {
    const query = queries[index];
    const interrupted =
      query.error !== null && canKeepOfflineReport(query.error);
    const report = query.data;
    const refused = report !== undefined && "refusal" in report;
    return {
      hostId,
      name,
      offline: !routable || interrupted,
      list: refused ? undefined : report,
      query: { isError: query.isError || refused, refetch: query.refetch },
      authorizeWrite: async (providerId, requireSignIn) => {
        verifyViewer();
        if (
          client === null ||
          client.getActiveHostId() !== hostId ||
          !isMember(getMembership(), hostId, personal)
        )
          throw new Error(
            "This computer no longer serves the selected environment.",
          );
        const admission = new AbortController();
        const stop = queryClient.getQueryCache().subscribe((event) => {
          if (
            event.query.queryHash === inventoryHash &&
            !isMember(getMembership(), hostId, personal)
          )
            admission.abort();
        });
        try {
          const list = await client.requestWithSignalRequiringHostMethodVersion(
            METHOD,
            request.params,
            admission.signal,
            REQUIRED_VERSION,
          );
          verifyViewer();
          if (
            admission.signal.aborted ||
            client.getActiveHostId() !== hostId ||
            !isMember(getMembership(), hostId, personal)
          )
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
        } catch (error) {
          if (
            !admission.signal.aborted &&
            error instanceof HostRpcError &&
            !canKeepOfflineReport(error)
          ) {
            const queryKey = options[index].queryKey;
            await queryClient.cancelQueries(
              { queryKey, exact: true },
              { revert: false, silent: true },
            );
            queryClient.setQueryData<ProviderReport>(queryKey, {
              refusal: error,
            });
          }
          throw error;
        } finally {
          stop();
        }
      },
    };
  });
}
