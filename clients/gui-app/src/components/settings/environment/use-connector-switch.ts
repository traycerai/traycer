import { useQueryClient } from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { EnvironmentConfigurationWriteResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import { refreshConfigurationReads } from "@/hooks/environment/environment-host-list-key";
import {
  MCP_SERVER_READS,
  configurationMcpServersKey,
  refreshGuardedServices,
  spentRenderedSnapshot,
  useConfigurationMcpServerMutations,
  useFencedMcpServerSetEnabled,
  type EnvironmentMcpServer,
  type GuardedConnectorFence,
} from "@/hooks/environment/team/use-mcp-servers";
import { useCloudProviderKeyScope } from "@/hooks/providers/use-cloud-provider-api-key-query";
import {
  answeredSince,
  useQueryAnswers,
  type QueryAnswers,
} from "@/hooks/use-query-answers";
import { answersShown } from "@/lib/query/answers-shown";
import { useConfigurationSource } from "./configuration-source";
import { useRowSwitches } from "./use-row-switches";

interface ConnectorSwitchPress {
  readonly enabled: boolean;
  readonly fence: GuardedConnectorFence | null;
  readonly onResult: (result: EnvironmentConfigurationWriteResponse) => void;
  readonly onFailed: (error: HostRpcError) => void;
}

interface ConnectorSwitch {
  /** Whether the server is on: where the person left it, until the list has that. */
  readonly on: boolean;
  /** Whether a press, or a read the next write needs, is still out. */
  readonly saving: boolean;
  readonly press: (press: ConnectorSwitchPress) => void;
}

/**
 * A connector's on and off. Its row holds it, not the page: a page of rows is
 * slow to draw, and a press draws its holder several times.
 */
export function useConnectorSwitch(
  server: EnvironmentMcpServer,
): ConnectorSwitch {
  const { serverId } = server;
  const source = useConfigurationSource();
  const queries = useQueryClient();
  const { environmentId, viewerId, identityGeneration } =
    useCloudProviderKeyScope();
  const { setEnabled } = useConfigurationMcpServerMutations();
  const fencedSetEnabled = useFencedMcpServerSetEnabled();
  const list = useQueryAnswers(
    configurationMcpServersKey(environmentId, viewerId),
  );
  const switches = useRowSwitches<true, QueryAnswers>(
    `${viewerId}:${identityGeneration}`,
    (asked) => answeredSince(list, asked),
  );
  return {
    on: switches.shown(serverId) ?? server.item !== null,
    saving: switches.saving(serverId),
    press: ({ enabled, fence, onResult, onFailed }) => {
      if (source.kind !== "pool") return;
      const write = { environmentId, serverId, enabled };
      let spent = false;
      switches.press(serverId, {
        enabled,
        send: () =>
          (fence === null
            ? setEnabled.mutateAsync(write)
            : fencedSetEnabled.mutateAsync({ ...write, fence })
          ).then(
            (result) => {
              onResult(result);
              const refused = result.outcome !== "saved";
              spent = spentRenderedSnapshot(refused, null);
              return refused ? null : (true as const);
            },
            (error: HostRpcError) => {
              onFailed(error);
              spent = spentRenderedSnapshot(false, error);
              return null;
            },
          ),
        reread: async () => {
          const services = refreshGuardedServices({
            queries,
            environmentId,
            viewerId,
            fence,
            spent,
          });
          const asked = await list.ask(() =>
            refreshConfigurationReads(queries, environmentId, MCP_SERVER_READS),
          );
          await services;
          // The page above draws the services: the next press needs the
          // snapshot it draws then.
          await answersShown();
          return asked;
        },
      });
    },
  };
}
