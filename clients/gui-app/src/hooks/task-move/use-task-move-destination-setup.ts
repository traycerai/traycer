import { useCallback, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { listConfigurationMcpServers } from "@traycer-clients/shared/environment/configuration-settings";
import {
  configurationRoleOf,
  mayChangeConfiguration,
  personalReadOnlyOnTeamComputer,
} from "@/components/settings/environment/configuration-source";
import { isEnvironmentListedSecret } from "@/components/settings/secrets/listed-secrets";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useConnectorServices } from "@/hooks/environment/use-connector-services";
import {
  environmentCloudQuery,
  useEnvironmentCloudOwnRead,
} from "@/hooks/environment/use-environment-cloud";
import { useEnvironmentSecretsReachComputers } from "@/hooks/environment/team/use-environment-secret-access";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useSecretsRead } from "@/hooks/environment/use-environment-secrets-calls";
import { useWindowHostOwnership } from "@/hooks/environment/use-window-host-is-team-computer";
import { settingsDetailsQueryKeys } from "@/lib/query-keys/settings-details-query-keys";
import type {
  DestinationConnectorServicesRead,
  DestinationConnectorsRead,
  DestinationMcpServersRead,
  DestinationSecretsRead,
} from "@/lib/task-move/task-move-dependencies";
import type { MoveDestinationAccess } from "@/lib/task-move/task-move-overview";

interface TaskMoveDestinationSetup {
  readonly access: MoveDestinationAccess;
  readonly secrets: DestinationSecretsRead;
  /** The service gives these secrets to the destination's computers too. */
  readonly secretsReachComputers: boolean;
  readonly connectors: DestinationConnectorsRead;
  readonly refresh: () => Promise<void>;
}

/**
 * Reads live destination secret names, connectors, and MCP servers for an
 * authorized destination environment using the same cache keys as Settings, so
 * changes made in Settings automatically reflect and clear setup items.
 */
export function useTaskMoveDestinationSetup(input: {
  readonly environmentId: string | null;
  readonly destinationKind: "team" | "personal";
  readonly enabled: boolean;
}): TaskMoveDestinationSetup {
  const { environmentId, destinationKind, enabled } = input;
  const queryClient = useQueryClient();
  const viewerId = useCloudChatViewerId();
  const envList = useEnvironmentListQuery(enabled);
  const windowOwnership = useWindowHostOwnership();
  const descriptor = envList.data?.environments.find((entry) =>
    destinationKind === "personal"
      ? entry.ownerKind === "user" &&
        (environmentId === null || entry.environmentId === environmentId)
      : entry.environmentId === environmentId &&
        entry.ownerKind === "organization",
  );
  const resolvedEnvironmentId = descriptor?.environmentId ?? null;
  const authorized = descriptor !== undefined;
  const canRead =
    enabled && !envList.isError && authorized && resolvedEnvironmentId !== null;
  const transportReadOnly = personalReadOnlyOnTeamComputer(
    destinationKind,
    windowOwnership !== "not-team",
  );
  const role =
    descriptor === undefined || envList.isError
      ? null
      : configurationRoleOf(descriptor);
  const canEdit =
    authorized &&
    !envList.isError &&
    mayChangeConfiguration(role) &&
    !transportReadOnly;

  const secretsQuery = useSecretsRead({
    method: "environment.secrets.list",
    params: { environmentId: resolvedEnvironmentId },
    enabled: canRead,
    poll: false,
  });

  const secretsReachComputers = useEnvironmentSecretsReachComputers(
    canRead ? resolvedEnvironmentId : null,
  );

  const connectorServices = useConnectorServices(
    canRead ? resolvedEnvironmentId : null,
  );

  const mcpServersQuery = useEnvironmentCloudOwnRead({
    method: "environment.configuration.mcpServers.list",
    params: { environmentId: resolvedEnvironmentId ?? "" },
    read: async (cloud) =>
      (await listConfigurationMcpServers(cloud, resolvedEnvironmentId ?? ""))
        .servers,
    enabled: canRead,
    poll: false,
  });

  const secrets = useMemo<DestinationSecretsRead>(() => {
    if (!enabled || envList.isPending) return { status: "loading" };
    if (envList.isError) return { status: "unavailable" };
    if (!authorized) return { status: "unauthorized" };
    if (secretsQuery.isError) return { status: "unavailable" };
    if (secretsQuery.data !== undefined) {
      const names = new Set<string>();
      const computerNames = new Set<string>();
      for (const secret of secretsQuery.data.secrets) {
        if (
          secret.revoked ||
          secret.state === "removed" ||
          !isEnvironmentListedSecret(secret)
        ) {
          continue;
        }
        for (const name of [secret.name, ...secret.variables]) names.add(name);
        // A computer gets a secret under its own name only.
        if (secret.computerRelease === "released") {
          computerNames.add(secret.name);
        }
      }
      return { status: "ok", names, computerNames };
    }
    return { status: "loading" };
  }, [
    authorized,
    enabled,
    envList.isError,
    envList.isPending,
    secretsQuery.data,
    secretsQuery.isError,
  ]);

  const services = useMemo<DestinationConnectorServicesRead>(() => {
    if (!enabled || envList.isPending) return { status: "loading" };
    if (envList.isError) return { status: "unavailable" };
    if (!authorized || connectorServices.accessRefused) {
      return { status: "unauthorized" };
    }
    if (connectorServices.isError) return { status: "unavailable" };
    if (connectorServices.data !== undefined) {
      return { status: "ok", services: connectorServices.data.connectors };
    }
    return { status: "loading" };
  }, [
    authorized,
    connectorServices.accessRefused,
    connectorServices.data,
    connectorServices.isError,
    enabled,
    envList.isError,
    envList.isPending,
  ]);

  const servers = useMemo<DestinationMcpServersRead>(() => {
    if (!enabled || envList.isPending) return { status: "loading" };
    if (envList.isError) return { status: "unavailable" };
    if (!authorized) return { status: "unauthorized" };
    if (mcpServersQuery.isError) return { status: "unavailable" };
    if (mcpServersQuery.data !== undefined) {
      return { status: "ok", servers: mcpServersQuery.data };
    }
    return { status: "loading" };
  }, [
    authorized,
    enabled,
    envList.isError,
    envList.isPending,
    mcpServersQuery.data,
    mcpServersQuery.isError,
  ]);

  const connectors = useMemo<DestinationConnectorsRead>(
    () => ({ services, servers }),
    [servers, services],
  );

  const refetchServices = connectorServices.refetch;
  const refresh = useCallback(async () => {
    if (resolvedEnvironmentId === null) return;
    const params = { environmentId: resolvedEnvironmentId };
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: environmentCloudQuery(
          "environment.secrets.list",
          params,
          viewerId,
          [],
        ).queryKey,
      }),
      queryClient.invalidateQueries({
        queryKey: settingsDetailsQueryKeys.secretCapabilities(
          resolvedEnvironmentId,
          viewerId,
        ),
      }),
      queryClient.invalidateQueries({
        queryKey: environmentCloudQuery(
          "environment.configuration.mcpServers.list",
          params,
          viewerId,
          [],
        ).queryKey,
      }),
      refetchServices(),
    ]);
  }, [queryClient, refetchServices, resolvedEnvironmentId, viewerId]);

  return {
    access: { canEdit, transportReadOnly },
    secrets,
    secretsReachComputers,
    connectors,
    refresh,
  };
}
