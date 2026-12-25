import { useCallback, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { SandboxSecretComputerRelease } from "@traycer/protocol/host/sandbox-secrets-human-routes";
import type { ListedSecret } from "@traycer-clients/shared/environment/configuration-secrets";
import { listConfigurationMcpServers } from "@traycer-clients/shared/environment/configuration-settings";
import {
  configurationRoleOf,
  mayChangeConfiguration,
  personalReadOnlyOnTeamComputer,
} from "@/components/settings/environment/configuration-source";
import { isEnvironmentListedSecret } from "@/components/settings/secrets/listed-secrets";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  givesSecretsToComputers,
  useSecretsCapabilitiesOf,
} from "@/hooks/environment/team/use-environment-secret-access";
import { useConnectorServices } from "@/hooks/environment/use-connector-services";
import {
  environmentCloudQuery,
  useEnvironmentCloudOwnRead,
} from "@/hooks/environment/use-environment-cloud";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useSecretsRead } from "@/hooks/environment/use-environment-secrets-calls";
import { useWindowHostOwnership } from "@/hooks/environment/use-window-host-is-team-computer";
import type {
  ComputerSecretsRead,
  DestinationConnectorServicesRead,
  DestinationConnectorsRead,
  DestinationMcpServersRead,
  DestinationSecretsRead,
} from "@/lib/task-move/task-move-dependencies";
import type { MoveDestinationAccess } from "@/lib/task-move/task-move-overview";

interface TaskMoveDestinationSetup {
  readonly access: MoveDestinationAccess;
  readonly secrets: DestinationSecretsRead;
  readonly connectors: DestinationConnectorsRead;
  readonly refresh: () => void;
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

  const capabilities = useSecretsCapabilitiesOf({
    environmentId: resolvedEnvironmentId,
    resolved: canRead,
  });
  const computersGetSecrets = givesSecretsToComputers(capabilities);
  const computersUnread =
    capabilities.canAsk &&
    capabilities.query.data === undefined &&
    !capabilities.query.isError;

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
    if (secretsQuery.data !== undefined) {
      const listed = secretsQuery.data.secrets.filter(
        (secret) =>
          !secret.revoked &&
          secret.state !== "removed" &&
          isEnvironmentListedSecret(secret),
      );
      const names = new Set(
        listed.flatMap((secret) => [secret.name, ...secret.variables]),
      );
      if (computersGetSecrets) {
        return { status: "ok", names, onComputers: computerAnswersOf(listed) };
      }
      return {
        status: "ok",
        names,
        onComputers: computersUnread ? "loading" : "none",
      };
    }
    if (secretsQuery.isError) return { status: "unavailable" };
    return { status: "loading" };
  }, [
    authorized,
    computersGetSecrets,
    computersUnread,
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
    if (connectorServices.data !== undefined) {
      return { status: "ok", services: connectorServices.data.connectors };
    }
    if (connectorServices.isError) return { status: "unavailable" };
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
    if (mcpServersQuery.data !== undefined) {
      return { status: "ok", servers: mcpServersQuery.data };
    }
    if (mcpServersQuery.isError) return { status: "unavailable" };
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
  const refresh = useCallback(() => {
    if (resolvedEnvironmentId === null) return;
    void queryClient.invalidateQueries({
      queryKey: environmentCloudQuery(
        "environment.secrets.list",
        { environmentId: resolvedEnvironmentId },
        viewerId,
        [],
      ).queryKey,
    });
    void queryClient.invalidateQueries({
      queryKey: environmentCloudQuery(
        "environment.configuration.mcpServers.list",
        { environmentId: resolvedEnvironmentId },
        viewerId,
        [],
      ).queryKey,
    });
    void refetchServices();
  }, [queryClient, refetchServices, resolvedEnvironmentId, viewerId]);

  return {
    access: { canEdit, transportReadOnly },
    secrets,
    connectors,
    refresh,
  };
}

/**
 * The list's answer about computers, by the name programs read. A computer
 * gets a secret under its own name only, so another secret's variable of a
 * name stays on sandboxes.
 */
function computerAnswersOf(
  secrets: readonly ListedSecret[],
): Exclude<ComputerSecretsRead, string> {
  const answers = new Map<string, SandboxSecretComputerRelease>();
  for (const { variables, computerRelease } of secrets) {
    if (computerRelease === undefined) continue;
    const reason =
      computerRelease === "released" ? "withheld" : computerRelease;
    for (const variable of variables) answers.set(variable, reason);
  }
  for (const { name, computerRelease } of secrets) {
    if (computerRelease !== undefined) answers.set(name, computerRelease);
  }
  return answers;
}
