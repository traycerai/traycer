import type { UseMutationResult, UseQueryResult } from "@tanstack/react-query";
import { useQueryClient } from "@tanstack/react-query";
import {
  putConfigurationMcpServer,
  createConfigurationOAuthMcpServer,
  listConfigurationMcpServers,
  connectConfigurationMcpServer,
  disconnectConfigurationMcpServer,
  deleteConfigurationMcpServer,
  setConfigurationMcpServerEnabled,
  type ConfigurationConnectorServer,
  type RenderedMcpServerFence,
} from "@traycer-clients/shared/environment/configuration-settings";
import type { ConnectorCatalogueEntry } from "@traycer/protocol/environment/connector-catalogue";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import type {
  HostRpcError,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  EnvironmentConfigurationMcpServerPutRequestV11,
  EnvironmentConfigurationMcpServerPutResponseV11,
  EnvironmentConfigurationWriteResponse,
  EnvironmentMcpServerCredentialV11,
} from "@traycer/protocol/host/environment/configuration-contracts";
import { useConfigurationSource } from "@/components/settings/environment/configuration-source";
import { invalidateConfigurationReads } from "@/hooks/environment/environment-host-list-key";
import { invalidateBotConnectorSettings } from "@/hooks/environment/use-direct-connector-action";
import { useAddressedEnvironment } from "@/hooks/environment/use-addressed-environment";
import {
  onPressedSignIn,
  useCloudSavePress,
  useEnvironmentCloudMutation,
  useEnvironmentCloudQuery,
  useEnvironmentCloudOwnRead,
  useEnvironmentHandOver,
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { hostClientUnavailableError } from "@/hooks/host/use-host-query";
import {
  environmentCloudHostError,
  type EnvironmentHandOver,
} from "@/lib/environment/environment-cloud-calls";
import type { HostRpcRegistry } from "@/lib/host";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { toastFromHostError } from "@/lib/host-error-toast";
import { withHostQueryErrorBoundary } from "@/lib/query/host-query-error-boundary";
import { environmentMutationKeys } from "@/lib/query-keys";

export type EnvironmentMcpServer = ResponseOfMethod<
  HostRpcRegistry,
  "environment.configuration.mcpServers.list"
>["servers"][number];

/**
 * The configuration's MCP servers, each with its `mcp_server` item, read by
 * the app itself from authn on the viewer's sign-in.
 */
export function useConfigurationMcpServersQuery(
  poll: boolean,
): UseQueryResult<readonly ConfigurationConnectorServer[], HostRpcError> {
  const source = useConfigurationSource();
  return useEnvironmentCloudOwnRead({
    method: "environment.configuration.mcpServers.list",
    params: {
      environmentId: source.kind === "pool" ? source.environmentId : "",
    },
    read: async (cloud) =>
      (
        await listConfigurationMcpServers(
          cloud,
          source.kind === "pool" ? source.environmentId : "",
        )
      ).servers,
    enabled: source.kind === "pool",
    poll,
  });
}

type ConnectorAction =
  | {
      kind: "create";
      environmentId: string;
      entry: ConnectorCatalogueEntry;
      name: string;
      fence: RenderedMcpServerFence | null;
    }
  | {
      kind: "connect";
      environmentId: string;
      serverId: string;
      fence: RenderedMcpServerFence | null;
    }
  | { kind: "disconnect"; environmentId: string; serverId: string };

interface ConnectorActionResult {
  authorizationUrl: string | null;
  reason: string | null;
  serverId: string | null;
}

async function performConnectorAction(
  cloud: EnvironmentCloud,
  action: ConnectorAction,
  handOver: EnvironmentHandOver,
): Promise<ConnectorActionResult> {
  let serverId: string | null =
    action.kind === "create" ? null : action.serverId;
  if (action.kind === "create") {
    const saved =
      action.entry.signIn !== "none"
        ? await createConfigurationOAuthMcpServer(
            cloud,
            action.environmentId,
            action.name,
            action.entry.url,
            action.entry.id,
            action.fence,
          )
        : await putConfigurationMcpServer(
            cloud,
            {
              environmentId: action.environmentId,
              serverId: null,
              name: action.name,
              transport: "http",
              url: action.entry.url,
              command: null,
              args: [],
              env: [],
              toolToggles: {},
              offFor: [],
              credential: { kind: "none" },
            },
            null,
            action.fence,
          );
    if (saved.outcome !== "saved")
      return {
        authorizationUrl: null,
        reason: saved.reason ?? saved.outcome,
        serverId: null,
      };
    serverId = saved.serverId;
    if (serverId === null) throw hostClientUnavailableError(SAVE_METHOD);
    if (action.entry.signIn === "none") {
      await handOver(action.environmentId);
      return { authorizationUrl: null, reason: null, serverId };
    }
  }
  if (serverId === null) throw hostClientUnavailableError(SAVE_METHOD);
  if (action.kind === "disconnect") {
    await disconnectConfigurationMcpServer(
      cloud,
      action.environmentId,
      serverId,
    );
    await handOver(action.environmentId);
    return { authorizationUrl: null, reason: null, serverId };
  }
  const connected = await connectConfigurationMcpServer(
    cloud,
    action.environmentId,
    serverId,
    action.fence,
  );
  if (connected.reason === null && connected.authorizationUrl === null)
    await handOver(action.environmentId);
  return {
    authorizationUrl: connected.authorizationUrl,
    reason: connected.reason,
    serverId,
  };
}

export function useConnectorAction() {
  const queries = useQueryClient();
  const press = useCloudSavePress();
  const handOver = useEnvironmentHandOver();
  return usePressCapturedMutation<
    ConnectorActionResult,
    HostRpcError,
    ConnectorAction,
    PressedCloudSave
  >(() => press(null), {
    mutationKey: environmentMutationKeys.configurationMcpServersPut(),
    mutationFn: (action, pressed) =>
      onPressedSignIn(pressed, SAVE_METHOD, SAVE_FAILED, (cloud) =>
        withHostQueryErrorBoundary(SAVE_METHOD, async () => {
          cloudVerdictPreflight(SAVE_METHOD)();
          if (cloud === null) throw hostClientUnavailableError(SAVE_METHOD);
          try {
            return await performConnectorAction(cloud, action, handOver);
          } catch (error) {
            throw environmentCloudHostError(SAVE_METHOD, error);
          }
        }),
      ),
    onSuccess: async (result, action) => {
      if (
        result.reason !== null ||
        result.authorizationUrl !== null ||
        action.kind === "disconnect" ||
        action.fence === null
      ) {
        return;
      }
      await invalidateBotConnectorSettings(queries);
    },
    onSettled: (_result, _error, action) =>
      invalidateConfigurationReads(
        queries,
        action.environmentId,
        MCP_SERVER_READS,
      ),
    onError: (error, action) =>
      toastFromHostError(
        error,
        action.kind === "disconnect"
          ? "Couldn't disconnect. Try again."
          : "Couldn't connect. Try again.",
      ),
  });
}

/**
 * The names of the MCP servers whose credential is the secret `secretId`, in
 * the environment a Secrets page names: a team's or Personal's, never a
 * Local row's, which has no MCP servers page. Empty until known, and while
 * `enabled` is false.
 */
export function useSecretMcpServerNames(
  secretId: string,
  enabled: boolean,
): readonly string[] {
  const { environmentId, resolved } = useAddressedEnvironment();
  const servers = useEnvironmentCloudQuery({
    method: "environment.configuration.mcpServers.list",
    params: { environmentId: environmentId ?? "" },
    cacheKeyIdentity: [],
    mapResponse: (response): readonly EnvironmentMcpServer[] =>
      response.servers,
    enabled: enabled && resolved && environmentId !== null,
    poll: false,
  });
  if (!enabled || environmentId === null) return NO_SERVER_NAMES;
  return (servers.data ?? [])
    .filter(
      (server) =>
        server.credential.kind === "secret" &&
        server.credential.secretId === secretId,
    )
    .map((server) => server.name);
}

const NO_SERVER_NAMES: readonly string[] = [];

/** Every read a server write moves: the servers, their items, the hosts' reports. */
const MCP_SERVER_READS = [
  "environment.configuration.mcpServers.list",
  "environment.configuration.items",
] as const;

/** Never its credential. */
export interface McpServerSave {
  readonly request: Omit<
    EnvironmentConfigurationMcpServerPutRequestV11,
    "credential"
  >;
  readonly seenItemRevision: number | null;
  readonly fence: RenderedMcpServerFence | null;
}

const SAVE_METHOD = "environment.configuration.mcpServers.put";
const SAVE_FAILED = "Couldn't save this server.";

/**
 * A server's declaration (`mcpServers.put`). The credential is read by
 * `readCredential` when the save is sent, so a typed value never becomes the
 * mutation's variables and reaches no mutation cache; null while it is still
 * missing, when nothing is sent.
 */
export type McpServerEnableOutcome = "saved" | "refused" | "unknown" | null;

export function useConfigurationMcpServerSave(
  readCredential: () => EnvironmentMcpServerCredentialV11 | null,
  enableAfterSave: boolean,
): UseMutationResult<
  EnvironmentConfigurationMcpServerPutResponseV11 & {
    enableOutcome: McpServerEnableOutcome;
  },
  HostRpcError,
  McpServerSave
> {
  const queries = useQueryClient();
  const press = useCloudSavePress();
  const handOver = useEnvironmentHandOver();
  return usePressCapturedMutation<
    EnvironmentConfigurationMcpServerPutResponseV11 & {
      enableOutcome: McpServerEnableOutcome;
    },
    HostRpcError,
    McpServerSave,
    PressedCloudSave
  >(() => press(null), {
    mutationKey: environmentMutationKeys.configurationMcpServersPut(),
    mutationFn: ({ request, seenItemRevision, fence }, pressed) =>
      onPressedSignIn(pressed, SAVE_METHOD, SAVE_FAILED, (cloud) =>
        withHostQueryErrorBoundary(SAVE_METHOD, async () => {
          cloudVerdictPreflight(SAVE_METHOD)();
          const credential = readCredential();
          if (cloud === null || credential === null)
            throw hostClientUnavailableError(SAVE_METHOD);
          try {
            const saved = await putConfigurationMcpServer(
              cloud,
              { ...request, credential },
              seenItemRevision,
              fence,
            );
            if (
              !enableAfterSave ||
              saved.outcome !== "saved" ||
              request.serverId === null ||
              seenItemRevision !== null
            ) {
              await handOver(request.environmentId);
              return { ...saved, enableOutcome: null };
            }
            try {
              const enabled = await setConfigurationMcpServerEnabled(cloud, {
                environmentId: request.environmentId,
                serverId: request.serverId,
                enabled: true,
              });
              await handOver(request.environmentId);
              return {
                ...saved,
                enableOutcome:
                  enabled.outcome === "saved" ? "saved" : "refused",
              };
            } catch {
              return { ...saved, enableOutcome: "unknown" };
            }
          } catch (error) {
            throw environmentCloudHostError(SAVE_METHOD, error);
          }
        }),
      ),
    onSuccess: (_result, { request }) =>
      invalidateConfigurationReads(
        queries,
        request.environmentId,
        MCP_SERVER_READS,
      ),
    onError: (error) => {
      toastFromHostError(error, SAVE_FAILED);
    },
  });
}

/**
 * A server's removal (`delete`), its Enabled switch (`setEnabled`), and its
 * item (`putItem`: the per-provider and per-tool switches).
 */
export function useConfigurationMcpServerMutations() {
  const queries = useQueryClient();
  // A configuration write refreshes every cached projection of its server
  // list, including readers mounted under another host scope.
  const reread = (environmentId: string): void =>
    invalidateConfigurationReads(queries, environmentId, MCP_SERVER_READS);
  const remove = useEnvironmentCloudMutation({
    method: "environment.configuration.mcpServers.delete",
    mutationKey: environmentMutationKeys.configurationMcpServersDelete(),
    errorMessage: "Couldn't remove this server.",
    invalidateMethods: [],
    onSuccess: (_result, request) => reread(request.environmentId),
  });
  const putItem = useEnvironmentCloudMutation({
    method: "environment.configuration.items.put",
    mutationKey: environmentMutationKeys.configurationItemsPut(),
    errorMessage: "Couldn't save these settings.",
    invalidateMethods: [],
    onSuccess: (_result, request) => reread(request.environmentId),
  });
  const setEnabled = useEnvironmentCloudMutation({
    method: "environment.configuration.mcpServers.setEnabled",
    mutationKey: environmentMutationKeys.configurationMcpServersSetEnabled(),
    // The toast names the server and the way it was switched.
    errorMessage: null,
    invalidateMethods: [],
    onSuccess: (_result, request) => reread(request.environmentId),
  });
  return { remove, putItem, setEnabled };
}

/** One DELETE of the selected tools row. Items stay until that request's fence passes. */
export function useFencedMcpServerRemove() {
  const queries = useQueryClient();
  const press = useCloudSavePress();
  return usePressCapturedMutation<
    EnvironmentConfigurationWriteResponse,
    HostRpcError,
    {
      readonly environmentId: string;
      readonly serverId: string;
      readonly fence: RenderedMcpServerFence;
    },
    PressedCloudSave
  >(() => press(null), {
    mutationKey: environmentMutationKeys.configurationMcpServersDelete(),
    mutationFn: ({ environmentId, serverId, fence }, pressed) =>
      onPressedSignIn(
        pressed,
        "environment.configuration.mcpServers.delete",
        "Couldn't remove this server.",
        (cloud) =>
          withHostQueryErrorBoundary(
            "environment.configuration.mcpServers.delete",
            async () => {
              cloudVerdictPreflight(
                "environment.configuration.mcpServers.delete",
              )();
              if (cloud === null) {
                throw hostClientUnavailableError(
                  "environment.configuration.mcpServers.delete",
                );
              }
              try {
                return await deleteConfigurationMcpServer(
                  cloud,
                  { environmentId, serverId },
                  fence,
                );
              } catch (error) {
                throw environmentCloudHostError(
                  "environment.configuration.mcpServers.delete",
                  error,
                );
              }
            },
          ),
      ),
    onSettled: (_result, _error, request) =>
      invalidateConfigurationReads(
        queries,
        request.environmentId,
        MCP_SERVER_READS,
      ),
  });
}
