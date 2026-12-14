import {
  useQueries,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { EnvironmentHostListResponseV12 } from "@traycer/protocol/host/environment/contracts";
import type {
  ProviderId,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import { environmentReadData } from "@/hooks/environment/environment-read-data";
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
const OFFLINE_REPORT_CACHE_MS = 30 * 60_000;

export interface EnvironmentProviderComputer {
  readonly hostId: string;
  readonly name: string;
  readonly offline: boolean;
  readonly list: ProvidersListResponse | undefined;
  readonly query: UseQueryResult<ProvidersListResponse, HostRpcError>;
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
  const queries = useQueries({
    queries: computers.map(({ hostId, client, routable }) => {
      const readiness = readHostReadiness(client);
      return hostQueryOptions<
        HostRpcRegistry,
        typeof METHOD,
        ProvidersListResponse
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
          },
          preflight: () => {
            cloudVerdictPreflight(METHOD)();
            const chosen = auth.chosenSignIn();
            if (
              chosen.userId !== scope.viewerId ||
              chosen.identityGeneration !== scope.identityGeneration
            )
              throw cloudReadRefusedWithoutVerdict(METHOD);
          },
          requiredHostMethodVersion: () => ({
            method: METHOD,
            version: { major: 10, minor: 20 },
          }),
          mapResponse: ({ response }) => response,
        },
        request,
        // Keep the same cache identity if the directory drops the endpoint.
        { readiness: { ...readiness, hostId }, servedByCloud: false },
        queryClient,
      );
    }),
  });
  useProvidersChangedHosts(
    computers.filter((host) => host.routable).map((host) => host.hostId),
  );

  return computers.map(({ hostId, name, routable }, index) => {
    const query = queries[index];
    const transportFailure =
      query.error !== null && isHostTransportFailure(query.error);
    return {
      hostId,
      name,
      offline: !routable || transportFailure,
      list:
        query.error === null || transportFailure
          ? environmentReadData(query)
          : undefined,
      query,
    };
  });
}

/** Recheck the versioned environment admission before a computer-local write. */
export async function verifyEnvironmentProviderComputer(
  computer: EnvironmentProviderComputer,
  providerId: ProviderId,
  requireSignIn: boolean,
): Promise<void> {
  const answer = await computer.query.refetch();
  if (answer.isError) throw answer.error;
  const state = answer.data?.providers.find(
    (row) => row.providerId === providerId,
  );
  if (state === undefined)
    throw new Error("This computer no longer reports the provider.");
  if (requireSignIn && state.localSignIn?.needsSignIn !== true) {
    throw new Error(
      "This computer no longer needs a local sign-in for this provider.",
    );
  }
}
