import type { SandboxConfigurationDefaults } from "@traycer-clients/shared/sandboxes/sandbox-stage-shape";
import {
  sandboxDefaultsOf,
  type ConfigurationSandboxDefaults,
} from "@traycer-clients/shared/sandboxes/sandbox-defaults";
export {
  SANDBOX_DEFAULTS_KIND,
  SANDBOX_DEFAULTS_KEY,
} from "@traycer-clients/shared/sandboxes/sandbox-defaults";
import { useCallback, useMemo } from "react";
import {
  queryOptions,
  useQueries,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  EnvironmentDescriptorV11,
  EnvironmentListResponseV11,
} from "@traycer/protocol/host/environment/contracts";
import {
  configurationRoleOf,
  type ConfigurationRole,
} from "@/components/settings/environment/configuration-source";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  environmentCloudQuery,
  beginEnvironmentCloudOperation,
  useEnvironmentCloud,
  useEnvironmentHandOver,
} from "@/hooks/environment/use-environment-cloud";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

const METHOD = "environment.configuration.items";

export type SandboxDefaultsRead =
  | { readonly kind: "pending" }
  | { readonly kind: "failed"; readonly retry: () => void }
  | { readonly kind: "ready"; readonly value: ConfigurationSandboxDefaults };

/**
 * Each configuration's sandbox defaults, by environment id, from its
 * `sandbox_defaults` item, read by the app itself from authn on the
 * viewer's sign-in. One read per environment, shared by the defaults card and
 * the composer's New rows; a save's reread (`useConfigurationItemMutations`)
 * refreshes both.
 */
export function useSandboxDefaults(
  environmentIds: readonly string[],
): ReadonlyMap<string, SandboxDefaultsRead> {
  const viewerId = useCloudChatViewerId();
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const cloud = useEnvironmentCloud();
  const handOver = useEnvironmentHandOver();
  const idsKey = environmentIds.join("\n");
  const ids = useMemo(
    () => idsKey.split("\n").filter((id) => id.length > 0),
    [idsKey],
  );
  const combine = useCallback(
    (
      results: Array<
        UseQueryResult<ConfigurationSandboxDefaults, HostRpcError>
      >,
    ): ReadonlyMap<string, SandboxDefaultsRead> =>
      new Map(
        ids.map((environmentId, index): [string, SandboxDefaultsRead] => {
          const result = results[index];
          if (result.status === "error") {
            return [
              environmentId,
              {
                kind: "failed",
                retry: () => {
                  void result.refetch();
                },
              },
            ];
          }
          return [
            environmentId,
            result.data === undefined
              ? { kind: "pending" }
              : { kind: "ready", value: result.data },
          ];
        }),
      ),
    [ids],
  );
  return useQueries({
    queries: ids.map((environmentId) =>
      // `cloud` is the sign-in of the viewer the key already names; adding it
      // would refetch on its identity alone.
      // eslint-disable-next-line @tanstack/query/exhaustive-deps
      queryOptions<ConfigurationSandboxDefaults, HostRpcError>({
        ...environmentCloudQuery(METHOD, { environmentId }, viewerId, []),
        queryFn: async (): Promise<ConfigurationSandboxDefaults> =>
          sandboxDefaultsOf(
            (
              await beginEnvironmentCloudOperation(cloud, handOver)(METHOD, {
                environmentId,
              })
            ).items,
          ),
        enabled: cloud !== null && viewerId.length > 0 && authorized,
      }),
    ),
    combine,
  });
}

/** A configuration's environment as the account's list names it, with the reader's role. */
export interface SandboxDefaultsEnvironment {
  readonly environmentId: string;
  readonly role: ConfigurationRole | null;
}

/**
 * The environments a configuration's defaults live in: Personal's and each
 * team's, by `personal` or team id. A configuration absent from the list
 * (not answered yet, or never set up) has none; `enabled` false reads none.
 */
export function useSandboxDefaultsEnvironments(
  enabled: boolean,
): ReadonlyMap<string, SandboxDefaultsEnvironment> {
  return useSandboxDefaultsEnvironmentMap(useEnvironmentListQuery(enabled));
}

function useSandboxDefaultsEnvironmentMap(
  list: UseQueryResult<EnvironmentListResponseV11, HostRpcError>,
): ReadonlyMap<string, SandboxDefaultsEnvironment> {
  const listFailed = list.isError;
  return useMemo(
    () =>
      new Map(
        (list.data?.environments ?? []).map(
          (descriptor: EnvironmentDescriptorV11) => {
            return [
              descriptor.ownerKind === "user" ? "personal" : descriptor.ownerId,
              {
                environmentId: descriptor.environmentId,
                // A failed re-read makes a team role unknown, whatever an earlier answer said.
                role:
                  listFailed && descriptor.ownerKind === "organization"
                    ? null
                    : configurationRoleOf(descriptor),
              },
            ];
          },
        ),
      ),
    [list.data, listFailed],
  );
}

/**
 * One configuration's defaults, by `personal` or team id: its environment
 * (`null` when it has none) and the read of its item (`null` with no
 * environment, so a create takes the built-in defaults).
 */
export function useConfigurationSandboxDefaults(configurationKey: string): {
  readonly environment: SandboxDefaultsEnvironment | null;
  readonly read: SandboxDefaultsRead | null;
} {
  const environment =
    useSandboxDefaultsEnvironments(true).get(configurationKey) ?? null;
  const reads = useSandboxDefaults(
    environment === null ? [] : [environment.environmentId],
  );
  return {
    environment,
    read:
      environment === null
        ? null
        : (reads.get(environment.environmentId) ?? { kind: "pending" }),
  };
}

/**
 * Deferred readers distinguish an unfinished first read from unset or failed
 * defaults. They can still use the viewer's cache before mounting observers.
 */
export function useSandboxDefaultsLookup(
  enabled: boolean,
  started: undefined,
): (configurationKey: string) => SandboxConfigurationDefaults | null;
export function useSandboxDefaultsLookup(
  enabled: boolean,
  started: boolean | undefined,
): (
  configurationKey: string,
) => SandboxConfigurationDefaults | null | undefined;
export function useSandboxDefaultsLookup(
  enabled: boolean,
  started: boolean | undefined,
): (
  configurationKey: string,
) => SandboxConfigurationDefaults | null | undefined {
  const observing = enabled && started !== false;
  const list = useEnvironmentListQuery(observing);
  const environments = useSandboxDefaultsEnvironmentMap(list);
  const queryClient = useQueryClient();
  const viewerId = useCloudChatViewerId();
  const reads = useSandboxDefaults(
    observing
      ? [...environments.values()].map((entry) => entry.environmentId)
      : [],
  );
  const waiting =
    enabled && started !== undefined && (!started || list.isEnabled);
  const directoryPending = list.isPending && list.errorUpdatedAt === 0;
  return useCallback(
    (configurationKey: string) => {
      const environment = environments.get(configurationKey);
      if (environment === undefined) {
        return waiting && directoryPending ? undefined : null;
      }
      const read = reads.get(environment.environmentId);
      if (read?.kind === "ready") return read.value.defaults;
      if (waiting && (!started || read?.kind === "pending")) {
        const { queryKey } = environmentCloudQuery(
          METHOD,
          { environmentId: environment.environmentId },
          viewerId,
          [],
        );
        const cached =
          queryClient.getQueryState<ConfigurationSandboxDefaults>(queryKey);
        if (cached === undefined) return undefined;
        if (cached.status === "error") return null;
        if (cached.data !== undefined) return cached.data.defaults;
        // A retry of a failed read retains the existing fallback behavior.
        return cached.errorUpdatedAt ? null : undefined;
      }
      return null;
    },
    [
      directoryPending,
      environments,
      queryClient,
      reads,
      started,
      viewerId,
      waiting,
    ],
  );
}
